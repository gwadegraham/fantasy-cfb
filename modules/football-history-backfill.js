// Past football seasons into the database, so a team page can show any season
// from 2014 on (its schedule, results, record, polls and lines), and so the
// projection backtests can read real history instead of a scratch download.
//
// The nightly jobs only ever write the active season, and the league began in
// 2023, so before this prod held 2023-2026 and nothing earlier. This fills a
// past season once, on demand. Every part checks what is already stored first
// and spends nothing on a part that is complete, so a re-run is free and the
// league's own seasons (2023-2025, written by the real jobs) are left alone
// except for the parts they never had (2023 records and lines; FPI for all).
//
// Per season, six parts, in this order:
//   teams     each FBS team's conference that year, as a Team.seasons entry
//             (1 CFBD call). Existing team docs only: a school CFBD lists that
//             we hold no doc for is reported, never invented.
//   games     the full FBS schedule, regular season and postseason (2 calls),
//             through the season ingest's own upsert (routes/games.js), plus
//             conference-title labels CFBD's old rows lack (see below).
//   rankings  every poll, every week (1 call).
//   records   CFBD's season records (1 call).
//   lines     betting lines (1 call), through the lines route's own upsert.
//   fpi       ESPN's weekly FPI (free: ESPN, not CFBD), with each row's
//             lastUpdated and whether that was before the week kicked off.
//   teamStats the team page's Stats tab: CFBD season totals (1 call), through
//             the weekly ingest's own pivot (routes/team-season-stats.js).
//   leaders   the Stats tab's season leaders (1 call), through
//             modules/player-season-leaders.js's pivot and pick.
//   recruiting that year's recruiting-class ranks (1 call), for the Season card.
//
// So about 9 CFBD calls a season, ~100 for 2014-2025. Past seasons only: the
// active season belongs to the jobs, and writing it here would race them.

const Game = require('../models/game');
const Team = require('../models/team');
const Ranking = require('../models/ranking');
const Record = require('../models/record');
const Betting = require('../models/bettingLine');
const FpiSnapshot = require('../models/fpiSnapshot');
const TeamSeasonStat = require('../models/teamSeasonStat');
const PlayerSeasonLeader = require('../models/playerSeasonLeader');
const Recruiting = require('../models/recruiting');
const { seasonStatOps } = require('../routes/team-season-stats');
const { pivotPlayers, pickLeaders } = require('./player-season-leaders');
const seasons = require('./active-season');
const { buildGameUpsertOp } = require('../routes/games');
const { lineUpsertOp } = require('../routes/betting-lines');

const CFBD = 'https://api.collegefootballdata.com';
const ESPN = 'https://sports.core.api.espn.com/v2/sports/football/leagues/college-football';

// CFBD's season data is complete from 2014 (the backtest's first season).
const FIRST_SEASON = 2014;
// CFBD labels conference title games in `notes` reliably from 2023 (2022 is
// partial). Before that the notes are empty and the game has to be recognised
// (labelConferenceTitles), which only ever fills a game CFBD left blank.
const NOTES_FROM = 2023;
// Below these, a stored part is partial and is fetched again. The smallest real
// season is 2020's: 542 regular-season games. On an object so the tests can
// lower them rather than write 500 games per case.
const LIMITS = { games: 500, teams: 100, rankings: 10, records: 100, lines: 400, fpi: 1000,
    teamStats: 100, leaders: 100, recruiting: 100 };
// ESPN's regular season never runs past week 16; stop there whatever it says.
const MAX_FPI_WEEK = 20;
// How hard to retry an ESPN week. On an object so the tests can drop the wait.
const ESPN_RETRY = { tries: 3, wait: 1500 };

// The ESPN fields kept, by ESPN's stat name.
const FPI_FIELDS = {
    fpi: 'fpi', projectedw: 'projectedWins', projectedl: 'projectedLosses',
    probwinconf: 'probWinConference', probmakeplayoffs: 'probMakePlayoff',
    probwintitle: 'probWinTitle', sosremainingrank: 'sosRemainingRank'
};

async function cfbdGet(path) {
    const res = await fetch(`${CFBD}${path}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json', 'Authorization': process.env.CFBD_API_KEY }
    });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`CFBD ${path} ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error(`CFBD ${path} did not return a list; nothing written.`);
    const rem = res.headers.get('x-calllimit-remaining');
    return { data, remainingCalls: rem != null ? Number(rem) : undefined };
}

// One ESPN week, or null when the season has no such week. A 404 or an empty
// page ends the season; anything else is retried, then thrown, because
// stopping early on a network blip would store half a season as if whole.
async function espnWeek(season, week, { tries = ESPN_RETRY.tries, wait = ESPN_RETRY.wait } = {}) {
    const url = `${ESPN}/seasons/${season}/types/2/weeks/${week}/powerindex?limit=300`;
    let last;
    for (let i = 0; i < tries; i++) {
        try {
            const res = await fetch(url);
            if (res.status === 404) return null;
            if (res.ok) {
                const body = await res.json();
                return body && Array.isArray(body.items) && body.items.length ? body.items : null;
            }
            last = new Error(`ESPN ${season} week ${week}: ${res.status}`);
        } catch (err) {
            last = err;
        }
        if (i < tries - 1 && wait) await new Promise(r => setTimeout(r, wait));
    }
    throw last;
}

// An ESPN powerindex item as an FpiSnapshot row, or null without a team id.
function fpiRow(item, season, week) {
    const m = item && item.team && String(item.team.$ref || '').match(/teams\/(\d+)/);
    if (!m) return null;
    const row = { season, week, teamId: Number(m[1]) };
    (item.predictives || []).concat(item.stats || []).forEach(p => {
        const key = p && FPI_FIELDS[p.name];
        if (key && Number.isFinite(Number(p.value))) row[key] = Number(p.value);
    });
    const when = item.lastUpdated ? new Date(item.lastUpdated) : null;
    row.lastUpdated = when && !isNaN(when) ? when : null;
    return row;
}

// Conference title games, for a season whose CFBD rows carry no notes. Returns
// a Map of game id -> label ("SEC Championship"). Two rules, because each
// misses games the other finds:
//
//   A. week 14+, two teams of the same conference, both with 12 games already
//      played. Misses a title game after a cancellation (2016 SEC: Florida's
//      LSU game; 2017 ACC: Miami's hurricane).
//   B. the conference's last week with a conference game holds exactly one,
//      week 13 or later. Misses a title game played the same week as other
//      conference games (2021 Pac-12).
//
// Measured against 2014-2025 (title games known from notes or the record):
// the union labels every title game 2014-2019 and 2021 bar one, and never a
// game that was not one before 2023. It does misfire from 2024 (Army-Navy, once
// Army joined the AAC), which is why it runs only where CFBD has no notes.
// When the rules pick different games in one conference, neither is labelled.
// A missed label shows as an ordinary game; a wrong one would not.
function labelConferenceTitles(games) {
    const reg = games.filter(g => g.seasonType === 'regular');
    const conf = g => g.homeConference && g.homeConference === g.awayConference
        && g.homeConference !== 'FBS Independents' ? g.homeConference : null;
    const played = (id, week) => reg.filter(g => (g.homeId === id || g.awayId === id) && g.week < week).length;

    const picks = {};
    const add = (c, g) => { (picks[c] = picks[c] || new Set()).add(g.id); };
    reg.forEach(g => {
        const c = conf(g);
        if (c && g.week >= 14 && played(g.homeId, g.week) >= 12 && played(g.awayId, g.week) >= 12) add(c, g);
    });
    const byConf = {};
    reg.forEach(g => { const c = conf(g); if (c) (byConf[c] = byConf[c] || []).push(g); });
    Object.entries(byConf).forEach(([c, list]) => {
        const last = Math.max(...list.map(g => g.week));
        const final = list.filter(g => g.week === last);
        if (final.length === 1 && last >= 13) add(c, final[0]);
    });

    const out = new Map();
    Object.entries(picks).forEach(([c, ids]) => {
        if (ids.size === 1) out.set([...ids][0], `${c} Championship`);
    });
    return out;
}

function activeSeason() {
    const raw = seasons.activeSeason('football');
    const active = raw == null ? NaN : Number(raw);
    if (!Number.isInteger(active)) throw new Error('No active football season — prime the season cache first.');
    return active;
}

const stored = (part, season, count) => ({ part, season, status: 'stored', fetched: 0, written: 0, calls: 0, stored: count });
const writtenCount = res => res.upsertedCount + res.matchedCount;
// An unordered bulkWrite that throws may have landed some rows, and enough of
// them would read as "stored" next time — hence the pointer to --force.
async function bulk(Model, ops, season, part) {
    // bulkWrite refuses an empty batch.
    if (!ops.length) return { upsertedCount: 0, matchedCount: 0, modifiedCount: 0 };
    try {
        return await Model.bulkWrite(ops, { ordered: false });
    } catch (err) {
        throw new Error(`${season}: ${part} write failed partway (${err.message}); re-run with --force to refill.`);
    }
}
const wrongSeason = (rows, season, field) => rows.filter(r => Number(r[field]) !== season).length;

async function backfillTeams(season, { force = false, dryRun = false } = {}) {
    const before = await Team.countDocuments({ 'seasons.season': season });
    if (!force && before >= LIMITS.teams) return stored('teams', season, before);

    const { data, remainingCalls } = await cfbdGet(`/teams?year=${season}`);
    const fbs = data.filter(t => t && t.id != null && String(t.classification || '').toLowerCase() === 'fbs' && t.conference);
    if (fbs.length < LIMITS.teams) throw new Error(`${season}: CFBD listed ${fbs.length} FBS teams, expected ${LIMITS.teams}+; nothing written.`);
    const known = new Set((await Team.find({ id: { $in: fbs.map(t => t.id) } }, { id: 1 }).lean()).map(t => t.id));
    const missing = fbs.filter(t => !known.has(t.id)).map(t => t.school);
    const out = { part: 'teams', season, fetched: fbs.length, calls: 1, remainingCalls, stored: before, missing };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    // Kept in season order: public/draft-pool-view.js reads a team's conference
    // off its LAST seasons entry, which has to stay the newest one.
    const ops = fbs.filter(t => known.has(t.id)).map(t => ({
        updateOne: {
            filter: { id: t.id, 'seasons.season': { $ne: season } },
            update: { $push: { seasons: { $each: [{ season, conference: t.conference }], $sort: { season: 1 } } } }
        }
    }));
    // A team that already has the season keeps its entry; only the conference
    // is brought in line, never its scores.
    const confOps = fbs.filter(t => known.has(t.id)).map(t => ({
        updateOne: {
            filter: { id: t.id, 'seasons.season': season },
            update: { $set: { 'seasons.$.conference': t.conference } }
        }
    }));
    const res = await bulk(Team, ops.concat(confOps), season, 'teams');
    return Object.assign(out, { status: 'written', written: res.modifiedCount });
}

async function backfillGames(season, { force = false, dryRun = false } = {}) {
    const before = await Game.countDocuments({ season, seasonType: 'regular', completed: true });
    if (!force && before >= LIMITS.games) return stored('games', season, before);

    const regular = await cfbdGet(`/games?year=${season}&seasonType=regular&classification=fbs`);
    const post = await cfbdGet(`/games?year=${season}&seasonType=postseason&classification=fbs`);
    const games = regular.data.concat(post.data);
    const elsewhere = wrongSeason(games, season, 'season');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} games are from another season — the year filter did not hold; nothing written.`);
    const finals = regular.data.filter(g => g.completed).length;
    if (finals < LIMITS.games) throw new Error(`${season}: only ${finals} final regular-season games, expected ${LIMITS.games}+; nothing written.`);
    const unfinished = games.filter(g => !g.completed).length;
    if (unfinished) throw new Error(`${season}: ${unfinished} games are not final — not a past season; nothing written.`);

    const labels = season < NOTES_FROM ? labelConferenceTitles(games) : new Map();
    let labelled = 0;
    games.forEach(g => {
        if (!g.notes && labels.has(g.id)) { g.notes = labels.get(g.id); labelled++; }
    });
    const out = { part: 'games', season, fetched: games.length, calls: 2, remainingCalls: post.remainingCalls, stored: before, labelled };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    const res = await bulk(Game, games.map(g => buildGameUpsertOp(g)).filter(Boolean), season, 'games');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

async function backfillRankings(season, { force = false, dryRun = false } = {}) {
    const before = await Ranking.countDocuments({ season });
    if (!force && before >= LIMITS.rankings) return stored('rankings', season, before);

    const { data, remainingCalls } = await cfbdGet(`/rankings?year=${season}`);
    const weeks = data.filter(w => w && w.week != null && w.seasonType);
    const elsewhere = wrongSeason(weeks, season, 'season');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} poll weeks are from another season; nothing written.`);
    if (weeks.length < LIMITS.rankings) throw new Error(`${season}: CFBD returned ${weeks.length} poll weeks, expected ${LIMITS.rankings}+; nothing written.`);
    const out = { part: 'rankings', season, fetched: weeks.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    // The same document routes/rankings.js's refresh writes.
    const ops = weeks.map(w => ({
        updateOne: {
            filter: { season, seasonType: w.seasonType, week: w.week },
            update: { $set: { season, seasonType: w.seasonType, week: w.week, polls: w.polls || [], fetchedAt: new Date() } },
            upsert: true
        }
    }));
    const res = await bulk(Ranking, ops, season, 'rankings');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

const RECORD_FIELDS = ['team', 'classification', 'conference', 'division', 'expectedWins', 'total',
    'conferenceGames', 'homeGames', 'awayGames', 'neutralSiteGames', 'regularSeason', 'postseason'];

async function backfillRecords(season, { force = false, dryRun = false } = {}) {
    const before = await Record.countDocuments({ year: season });
    if (!force && before >= LIMITS.records) return stored('records', season, before);

    const { data, remainingCalls } = await cfbdGet(`/records?year=${season}`);
    const rows = data.filter(r => r && r.teamId != null);
    const elsewhere = wrongSeason(rows, season, 'year');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} records are from another season; nothing written.`);
    if (rows.length < LIMITS.records) throw new Error(`${season}: CFBD returned ${rows.length} records, expected ${LIMITS.records}+; nothing written.`);
    const out = { part: 'records', season, fetched: rows.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    // Keyed as routes/records.js keys them: team id and year.
    const ops = rows.map(r => {
        const set = { year: season, teamId: r.teamId };
        RECORD_FIELDS.forEach(f => { if (r[f] !== undefined) set[f] = r[f]; });
        return { updateOne: { filter: { teamId: r.teamId, year: season }, update: { $set: set }, upsert: true } };
    });
    const res = await bulk(Record, ops, season, 'records');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

async function backfillLines(season, { force = false, dryRun = false } = {}) {
    const before = await Betting.countDocuments({ season });
    if (!force && before >= LIMITS.lines) return stored('lines', season, before);

    const { data, remainingCalls } = await cfbdGet(`/lines?year=${season}`);
    const elsewhere = wrongSeason(data, season, 'season');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} lines are from another season; nothing written.`);
    if (data.length < LIMITS.lines) throw new Error(`${season}: CFBD returned ${data.length} lines, expected ${LIMITS.lines}+; nothing written.`);
    const out = { part: 'lines', season, fetched: data.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    const res = await bulk(Betting, data.map(lineUpsertOp).filter(Boolean), season, 'lines');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

// After games, so each week's first kickoff is there to judge the rows by.
async function backfillFpi(season, { force = false, dryRun = false } = {}) {
    const before = await FpiSnapshot.countDocuments({ season });
    if (!force && before >= LIMITS.fpi) return stored('fpi', season, before);

    const rows = [];
    let weeks = 0;
    for (let week = 1; week <= MAX_FPI_WEEK; week++) {
        const items = await espnWeek(season, week);
        if (!items) break;
        weeks++;
        items.forEach(it => { const r = fpiRow(it, season, week); if (r) rows.push(r); });
    }
    if (rows.length < LIMITS.fpi) throw new Error(`${season}: ESPN returned ${rows.length} FPI rows over ${weeks} weeks, expected ${LIMITS.fpi}+; nothing written.`);

    const kickoffs = await Game.aggregate([
        { $match: { season, seasonType: 'regular' } },
        { $group: { _id: '$week', first: { $min: '$startDate' } } }
    ]);
    const firstKick = new Map(kickoffs.map(k => [k._id, new Date(k.first)]));
    rows.forEach(r => {
        const kick = firstKick.get(r.week);
        r.beforeKickoff = kick && !isNaN(kick) && r.lastUpdated ? r.lastUpdated < kick : null;
    });
    const honest = rows.filter(r => r.beforeKickoff === true).length;
    const out = { part: 'fpi', season, fetched: rows.length, weeks, calls: 0, stored: before, honest };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    const ops = rows.map(r => ({
        updateOne: {
            filter: { season, week: r.week, teamId: r.teamId },
            update: { $set: Object.assign({}, r, { fetchedAt: new Date() }) },
            upsert: true
        }
    }));
    const res = await bulk(FpiSnapshot, ops, season, 'fpi');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

async function backfillTeamStats(season, { force = false, dryRun = false } = {}) {
    const before = await TeamSeasonStat.countDocuments({ season });
    if (!force && before >= LIMITS.teamStats) return stored('teamStats', season, before);

    const { data, remainingCalls } = await cfbdGet(`/stats/season?year=${season}&classification=fbs`);
    const elsewhere = wrongSeason(data, season, 'season');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} team-stat rows are from another season; nothing written.`);
    const ops = seasonStatOps(data);
    if (ops.length < LIMITS.teamStats) throw new Error(`${season}: CFBD returned stats for ${ops.length} teams, expected ${LIMITS.teamStats}+; nothing written.`);
    const out = { part: 'teamStats', season, fetched: ops.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    const res = await bulk(TeamSeasonStat, ops, season, 'teamStats');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

async function backfillLeaders(season, { force = false, dryRun = false } = {}) {
    const before = await PlayerSeasonLeader.countDocuments({ season });
    if (!force && before >= LIMITS.leaders) return stored('leaders', season, before);

    const { data, remainingCalls } = await cfbdGet(`/stats/player/season?year=${season}`);
    const elsewhere = wrongSeason(data, season, 'season');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} player-stat rows are from another season; nothing written.`);
    const byTeam = pivotPlayers(data);
    const teams = Object.keys(byTeam);
    if (teams.length < LIMITS.leaders) throw new Error(`${season}: CFBD returned player stats for ${teams.length} teams, expected ${LIMITS.leaders}+; nothing written.`);
    const out = { part: 'leaders', season, fetched: teams.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    // The document ingestSeasonLeaders writes.
    const ops = teams.map(team => ({
        updateOne: {
            filter: { season, team },
            update: { $set: { season, team, leaders: pickLeaders(byTeam[team]) } },
            upsert: true
        }
    }));
    const res = await bulk(PlayerSeasonLeader, ops, season, 'leaders');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

async function backfillRecruiting(season, { force = false, dryRun = false } = {}) {
    const before = await Recruiting.countDocuments({ year: season });
    if (!force && before >= LIMITS.recruiting) return stored('recruiting', season, before);

    const { data, remainingCalls } = await cfbdGet(`/recruiting/teams?year=${season}`);
    const rows = data.filter(r => r && r.team && r.rank != null);
    const elsewhere = wrongSeason(rows, season, 'year');
    if (elsewhere) throw new Error(`${season}: ${elsewhere} recruiting rows are from another year; nothing written.`);
    if (rows.length < LIMITS.recruiting) throw new Error(`${season}: CFBD returned ${rows.length} recruiting classes, expected ${LIMITS.recruiting}+; nothing written.`);
    const out = { part: 'recruiting', season, fetched: rows.length, calls: 1, remainingCalls, stored: before };
    if (dryRun) return Object.assign(out, { status: 'dry-run', written: 0 });

    // routes/recruiting.js's shape, keyed on year and team as it checks.
    const ops = rows.map(r => ({
        updateOne: {
            filter: { year: season, team: r.team },
            update: { $set: { year: season, team: r.team, rank: r.rank, points: r.points == null ? null : String(r.points) } },
            upsert: true
        }
    }));
    const res = await bulk(Recruiting, ops, season, 'recruiting');
    return Object.assign(out, { status: 'written', written: writtenCount(res) });
}

const PARTS = [backfillTeams, backfillGames, backfillRankings, backfillRecords, backfillLines, backfillFpi,
    backfillTeamStats, backfillLeaders, backfillRecruiting];

// Seasons oldest first; refuses anything before 2014 or from the active season on.
async function backfill(list, opts = {}) {
    const active = activeSeason();
    const bad = list.filter(s => !Number.isInteger(s) || s < FIRST_SEASON || s >= active);
    if (bad.length) throw new Error(`Past seasons ${FIRST_SEASON}-${active - 1} only (the active football season is ${active}): ${bad.join(', ')}`);
    const results = [];
    for (const season of [...new Set(list)].sort((a, b) => a - b)) {
        const parts = [];
        for (const part of PARTS) parts.push(await part(season, opts));
        results.push({ season, parts });
    }
    return results;
}

// Every season from 2014 to the one before the active season.
function pastSeasons() {
    const active = activeSeason();
    return Array.from({ length: Math.max(0, active - FIRST_SEASON) }, (_, i) => FIRST_SEASON + i);
}

module.exports = {
    backfill, pastSeasons, labelConferenceTitles, fpiRow, espnWeek,
    backfillTeams, backfillGames, backfillRankings, backfillRecords, backfillLines, backfillFpi,
    backfillTeamStats, backfillLeaders, backfillRecruiting,
    FIRST_SEASON, LIMITS, ESPN_RETRY
};
