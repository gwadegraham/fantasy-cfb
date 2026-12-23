// What the phone widget shows. Read-only, stored data only.
//
//   now      what needs the person: a Captain not picked yet, and their teams'
//            games, live first (modules/widget-now.js)
//   leagues  rank, points and next game per league. The first version of the
//            script draws this, and phones keep an old script until its owner
//            pastes a new one, so it has to stay.
//
// Totals follow Standings: the stored season total, or in a head-to-head league
// the weekly rows plus the bonus decided live (computeH2HAwards, the function
// GET /standings/h2h uses), because Standings pays a settled week before the
// scoring pass banks it. Live/final is each sport's own gameState, the
// scoreboard's.

const Game = require('../models/game');
const HoopsGame = require('../models/hoopsGame');
const ScoringConfig = require('../models/scoringConfig');
const franchiseRepo = require('./franchise-repo');
const leagueCatalog = require('./league-catalog');
const seasons = require('./active-season');
const footballState = require('./league-scoreboard').gameState;
const hoopsState = require('./hoops-league-scoreboard').gameState;
const { computeH2HAwards, pinnedH2HIds, baseWeekScore, h2hRoster, H2H_MAX_WEEK } = require('./h2h');
const hoopsH2H = require('./hoops-h2h');
const { engagementForSeason } = require('./scoring-defaults');
const { isDead, rosterIds } = require('./hoops-scoring-pass');
const { MAX_GAME_MS } = require('./game-window');
const { captainNeeded, nowGames } = require('./widget-now');
const { competitionRanks } = require('../public/league-rank.js');
const { seasonOf } = require('../public/season-of.js');

const DAY_MS = 24 * 60 * 60 * 1000;
// How far back a game can have started and still be on, or be today's TBD
// (stored as midnight Eastern, so it is "past" all day).
const LOOKBACK_MS = Math.max(MAX_GAME_MS, DAY_MS);

const round = (v) => Math.round((v || 0) * 10) / 10;

// The roster's games that are on now, then those still to start, soonest first.
// `games` are { startDate, startTimeTbd, state, homeId, homeTeam, awayId, awayTeam }.
function openGames(games, ids, nowMs) {
    const mine = new Set(ids.map(Number));
    const start = (g) => new Date(g.startDate).getTime();
    return (games || []).filter(g => {
        if (!mine.has(Number(g.homeId)) && !mine.has(Number(g.awayId))) return false;
        if (g.state === 'live') return true;
        if (g.state !== 'pre' || !Number.isFinite(start(g))) return false;
        return start(g) >= nowMs || (!!g.startTimeTbd && nowMs - start(g) < DAY_MS);
    }).sort((a, b) => (b.state === 'live') - (a.state === 'live') || start(a) - start(b));
}

function pickNext(games, ids, nowMs) {
    const g = openGames(games, ids, nowMs)[0];
    if (!g) return null;
    const mine = new Set(ids.map(Number));
    const home = mine.has(Number(g.homeId));
    return {
        team: home ? g.homeTeam : g.awayTeam,
        opponent: home ? g.awayTeam : g.homeTeam,
        at: !home && !g.neutralSite,
        live: g.state === 'live',
        startDate: new Date(g.startDate).toISOString(),
        startTimeTbd: !!g.startTimeTbd
    };
}

async function gamesFor(sport, season, ids, nowMs) {
    if (!ids.length) return [];
    const from = new Date(nowMs - LOOKBACK_MS);
    if (sport === 'basketball') {
        const rows = await HoopsGame.find({
            season, startDate: { $gte: from },
            $or: [{ homeTeamId: { $in: ids } }, { awayTeamId: { $in: ids } }]
        }, { id: 1, startDate: 1, startTimeTbd: 1, status: 1, neutralSite: 1, homePoints: 1, awayPoints: 1, period: 1,
            homeTeamId: 1, homeTeam: 1, awayTeamId: 1, awayTeam: 1 }).lean();
        return rows.filter(g => !isDead(g)).map(g => Object.assign(g, {
            homeId: g.homeTeamId, awayId: g.awayTeamId, state: hoopsState(g, nowMs)
        }));
    }
    // Football's startDate is an ISO string, which compares in date order.
    const rows = await Game.find({
        season, startDate: { $gte: from.toISOString() },
        $or: [{ homeId: { $in: ids } }, { awayId: { $in: ids } }]
    }, { id: 1, startDate: 1, startTimeTbd: 1, completed: 1, neutralSite: 1, homePoints: 1, awayPoints: 1, period: 1,
        homeId: 1, homeTeam: 1, awayId: 1, awayTeam: 1 }).lean();
    return rows.map(g => Object.assign(g, { state: footballState(g, nowMs) }));
}

// The managers Standings ranks, as { id, total, ids: roster team ids }.
async function classicManagers(league, season) {
    // Subfields only: a whole season entry carries every roster in full.
    const users = await franchiseRepo.byLeagueAndSeason(league, season, {
        fields: ['seasons.season', 'seasons.cumulativeScore', 'seasons.teams.id', 'seasons.teamRefs']
    });
    return users.map(u => {
        const entry = seasonOf(u, season) || {};
        return { id: String(u._id), total: round(entry.cumulativeScore), ids: rosterIds(entry) };
    });
}

async function h2hManagers(league, sport, season, cfgDoc, eng, nowMs) {
    const users = await franchiseRepo.h2hManagers(league, season);
    const pinnedIds = pinnedH2HIds(cfgDoc, season);
    const rosterOf = new Map(users.map(u => [String(u._id), rosterIds(seasonOf(u, season))]));
    const bonuses = { season, pinnedIds, winBonus: eng.h2hWinBonus, tieBonus: eng.h2hTieBonus };
    let entrants = users, awards;
    if (sport === 'basketball') {
        const inputs = await hoopsH2H.h2hInputs({ users, season, nowMs });
        entrants = inputs.users;   // rosters filled in from their refs
        ({ awards } = computeH2HAwards({ ...bonuses, users: entrants, games: inputs.games,
            maxWeek: inputs.maxWeek, weeks: inputs.weeks, weekBase: hoopsH2H.modeWeekBase }));
    } else {
        const drafted = [...new Set([...rosterOf.values()].flat())];
        const games = await Game.find({
            season, seasonType: 'regular', week: { $lte: H2H_MAX_WEEK },
            $or: [{ homeId: { $in: drafted } }, { awayId: { $in: drafted } }]
        }, { id: 1, week: 1, seasonType: 1, completed: 1, homeId: 1, awayId: 1, _id: 0 }).lean();
        ({ awards } = computeH2HAwards({ ...bonuses, users, games }));
    }
    const listed = new Set(h2hRoster(entrants, season, pinnedIds));
    return users.filter(u => listed.has(String(u._id))).map(u => {
        const id = String(u._id);
        const base = (seasonOf(u, season).weeklyScore || []).reduce((sum, e) => sum + baseWeekScore(e), 0);
        const bonus = Object.values(awards[id] || {}).reduce((sum, a) => sum + a.bonus, 0);
        return { id, total: round(base + bonus), ids: rosterOf.get(id) };
    });
}

async function leagueRow(accountId, league, name, nowMs) {
    const season = Number(seasons.seasonForLeague(league));
    const sport = seasons.sportForLeague(league);
    const cfgDoc = await ScoringConfig.findOne({ league }).lean();
    const eng = engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season);
    const managers = eng.h2hEnabled
        ? await h2hManagers(league, sport, season, cfgDoc, eng, nowMs)
        : await classicManagers(league, season);
    const idx = managers.findIndex(m => m.id === String(accountId));
    if (idx < 0) return null;

    const me = managers[idx];
    // Before anyone scores, everybody is tied for first: that is not a rank.
    const started = managers.some(m => m.total !== 0);
    const place = started ? competitionRanks(managers, m => m.total)[idx] : null;
    const games = await gamesFor(sport, season, me.ids, nowMs);
    const row = {
        league: name || league,
        sport,
        rank: place ? place.rank : null,
        tie: !!(place && place.tie),
        of: managers.length,
        points: me.total,
        next: pickNext(games, me.ids, nowMs)
    };
    return { row, sport, season, ids: me.ids, open: openGames(games, me.ids, nowMs),
        captain: eng.captainEnabled ? await captainNeeded({ accountId, league, sport, season, nowMs }) : null };
}

async function widgetData(accountId, nowMs = Date.now()) {
    const [held, named] = await Promise.all([
        franchiseRepo.seasonsByLeague(accountId), leagueCatalog.named()
    ]);
    const nameOf = new Map(named.map(l => [l.code, l.name]));
    // Only leagues played THIS season, each in its own sport's season.
    const current = held.filter(f => seasonOf(f, seasons.seasonForLeague(f.league)));
    const rows = await Promise.all(current.map(f => leagueRow(accountId, f.league, nameOf.get(f.league), nowMs)));
    const found = rows.filter(Boolean);
    return {
        now: {
            captain: found.map(f => f.captain).filter(Boolean)
                .sort((a, b) => a.lockAt.localeCompare(b.lockAt))[0] || null,
            games: await nowGames(found)
        },
        leagues: found.map(f => f.row)
            .sort((a, b) => a.sport.localeCompare(b.sport) || a.league.localeCompare(b.league))
    };
}

module.exports = { widgetData, pickNext };
