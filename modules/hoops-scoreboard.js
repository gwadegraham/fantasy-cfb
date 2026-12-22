// Basketball live scores from CBBD /scoreboard (#505) — the counterpart of
// football's modules/scoreboard.js.
//
// /scoreboard is QUOTA-FREE (it does not count against the shared 30k pool),
// which is what makes polling it every few seconds on game nights affordable.
// Shape, from CBBD's published spec (api-docs.json, ScoreboardGame): id,
// status (scheduled | in_progress | final | postponed | cancelled), period,
// clock, and per side { id, points, lineScores }. There is no possession or
// last-play detail, unlike football's.
//
// Its `id` IS the id /games returns (the one our rows carry): observed in
// prod, e.g. 121 of 121 rows matched on 17 Dec 2026. What is NOT guaranteed is
// that the two feeds agree on a game's TEAMS. Three games in Nov–Dec 2026
// matched an id but not its teams and were skipped all night: no live score,
// no alerts, scored a day late. Their rows were never captured, so the cause
// is unknown. Each mismatch now names the game and both team pairs
// (`mismatches`), so the next one shows what disagreed.

const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const { detectHoopsEvents } = require('./hoops-score-events');
const espnBoard = require('./hoops-espn-scoreboard');

const LIVE = new Set(['in_progress', 'final']);

function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// The $set for one scoreboard row, or null if there is nothing to write.
//
// Points are written only once a game is under way or over: CBBD sends 0-0
// on a SCHEDULED game (routes/hoopsGames.js documents the same trap on the
// ingest), and storing those zeros would make every unplayed game a 0-0
// result. A FINAL already stored is never walked back to in_progress — a
// lagging scoreboard must not un-finish a game that has been scored.
// Only what CHANGED is returned (null when nothing did), so a poll over an
// unchanged scoreboard writes nothing — no bulkWrite, and no JobRun, on a
// quiet minute of a busy night.
function changedOnly(set, stored) {
    if (!stored) return set;
    const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
    const out = {};
    for (const [k, v] of Object.entries(set)) if (!same(v, stored[k])) out[k] = v;
    return Object.keys(out).length ? out : null;
}

// A live game never runs backwards either. Two feeds now write it (ESPN's
// running numbers over CBBD's, modules/hoops-espn-scoreboard.js), and on a
// tick where ESPN fails, CBBD's row — up to a minute older — arrives alone.
// Writing it would wind the clock back, drop points and, for a game ESPN
// tipped before CBBD did, un-tip it (and announce the tip-off twice). So an
// in-progress game ignores a row that is scheduled again, or is behind by
// espnBoard.behind's rule — which still lets a score correction through once
// the clock has moved on, rather than freezing the game.
function behindStored(status, row, stored) {
    if (!stored || stored.status !== 'in_progress') return false;
    if (status === 'scheduled') return true;
    if (status !== 'in_progress') return false;
    return espnBoard.behind(
        { period: row.period, clock: row.clock, home: row.homeTeam && row.homeTeam.points, away: row.awayTeam && row.awayTeam.points },
        { period: stored.period, clock: stored.clock, home: stored.homePoints, away: stored.awayPoints });
}

function updateFor(row, stored) {
    if (!row || row.id == null || !row.status) return null;
    const status = String(row.status).toLowerCase();
    if (stored && stored.status === 'final' && status !== 'final') return null;
    if (behindStored(status, row, stored)) return null;
    const set = { status };
    if (LIVE.has(status)) {
        const home = num(row.homeTeam && row.homeTeam.points);
        const away = num(row.awayTeam && row.awayTeam.points);
        if (home !== null) set.homePoints = home;
        if (away !== null) set.awayPoints = away;
        const hl = row.homeTeam && row.homeTeam.lineScores;
        const al = row.awayTeam && row.awayTeam.lineScores;
        if (Array.isArray(hl)) set.homePeriodPoints = hl.map(Number);
        if (Array.isArray(al)) set.awayPeriodPoints = al.map(Number);
        if (num(row.period) !== null) set.period = num(row.period);
        if (row.clock != null) set.clock = String(row.clock);
        if (status === 'final' && home !== null && away !== null && home !== away) {
            set.homeWinner = home > away;
            set.awayWinner = away > home;
        }
    }
    return changedOnly(set, stored);
}

// Each stored game's teams' ESPN ids, keyed `${season}:${teamId}` — what lets
// the ESPN overlay match sides by team rather than by ESPN's home/away.
async function espnTeamIds(games) {
    if (!games.length) return new Map();
    const teams = await HoopsTeam.find({
        season: { $in: [...new Set(games.map(g => g.season))] },
        id: { $in: [...new Set(games.flatMap(g => [Number(g.homeTeamId), Number(g.awayTeamId)]))] }
    }, { id: 1, season: 1, sourceId: 1, _id: 0 }).lean();
    return new Map(teams.filter(t => t.sourceId != null).map(t => [`${t.season}:${t.id}`, String(t.sourceId)]));
}

// The row with home and away exchanged: each side's id, points and half
// scores travel with their own team.
function flipSides(row) {
    return Object.assign({}, row, { homeTeam: row.awayTeam, awayTeam: row.homeTeam });
}

// "Villanova (338) @ Saint Joseph's (251)", for a mismatch message. Ids are
// taken as sent: a missing one reads "?", not the 0 that Number(null) makes.
function pairLabel(awayName, awayId, homeName, homeId) {
    const side = (name, id) => `${name || '?'} (${id == null || id === '' ? '?' : id})`;
    return `${side(awayName, awayId)} @ ${side(homeName, homeId)}`;
}

// Apply a scoreboard payload to the stored games. Returns what changed,
// which games went final on this pass (with the week they belong to, for the
// completion batch), and the push-alert events this pass produced, keyed by
// game id (modules/hoops-score-events.js). `swapped` counts rows written after
// a home/away flip; `mismatches` names each row skipped for its teams.
//
// `espn` (Map<espnEventId, event>, from modules/hoops-espn-scoreboard.js) lays
// ESPN's fresher running score and clock over each matched row, keyed by the
// stored game's sourceId; `fromEspn` counts the rows it changed.
async function applyScoreboard(rows, { espn = null } = {}) {
    const list = (rows || []).filter(r => r && r.id != null);
    if (!list.length) return { rows: 0, matched: 0, mismatched: 0, mismatches: [], swapped: 0, updated: 0, fromEspn: 0, newlyFinal: [], events: {} };
    const ids = list.map(r => Number(r.id));
    const stored = await HoopsGame.find({ id: { $in: ids } }, {
        id: 1, sourceId: 1, status: 1, week: 1, season: 1, seasonType: 1, homeTeamId: 1, awayTeamId: 1, homeTeam: 1, awayTeam: 1,
        homePoints: 1, awayPoints: 1, homePeriodPoints: 1, awayPeriodPoints: 1, period: 1, clock: 1, homeWinner: 1, awayWinner: 1, _id: 0
    }).lean();
    const byId = new Map(stored.map(g => [Number(g.id), g]));
    const espnIds = espn && espn.size ? await espnTeamIds(stored.filter(g => g.sourceId != null && espn.has(String(g.sourceId)))) : null;

    const ops = [];
    const newlyFinal = [];
    const events = {};
    const mismatches = [];
    let swapped = 0;
    let fromEspn = 0;
    for (const cbbdRow of list) {
        let row = cbbdRow;
        const prev = byId.get(Number(row.id));
        if (!prev) continue;
        // The two TEAMS are what make a row this game. A row whose teams
        // disagree is never written: a partial id collision would otherwise
        // put live points and a final on somebody else's game, silently.
        // The same two teams with home and away the other way round are
        // still this game, so the row is flipped to the stored orientation.
        const home = Number(row.homeTeam && row.homeTeam.id);
        const away = Number(row.awayTeam && row.awayTeam.id);
        const storedHome = Number(prev.homeTeamId);
        const storedAway = Number(prev.awayTeamId);
        // A missing id is unknown, not team 0 (Number(null) is 0): the swap
        // needs all four ids actually present, or it could "match" on one team.
        const known = [row.homeTeam && row.homeTeam.id, row.awayTeam && row.awayTeam.id, prev.homeTeamId, prev.awayTeamId]
            .every(v => v != null && v !== '');
        const isSwapped = known && home === storedAway && away === storedHome && home !== away;
        if (isSwapped) {
            row = flipSides(row);
            swapped++;
        } else if (home !== storedHome || away !== storedAway) {
            mismatches.push({
                id: Number(row.id),
                scoreboard: pairLabel(row.awayTeam && row.awayTeam.location, row.awayTeam && row.awayTeam.id,
                    row.homeTeam && row.homeTeam.location, row.homeTeam && row.homeTeam.id),
                stored: pairLabel(prev.awayTeam, prev.awayTeamId, prev.homeTeam, prev.homeTeamId)
            });
            continue;
        }
        const base = row;
        if (espn && prev.sourceId != null) {
            const ids = espnIds && { home: espnIds.get(`${prev.season}:${prev.homeTeamId}`), away: espnIds.get(`${prev.season}:${prev.awayTeamId}`) };
            // Without both teams' ESPN ids the overlay falls back to ESPN's
            // own home and away. A swapped row is a game the feeds already
            // disagree on sides for, so it gets ESPN only when both ids pin it.
            const pinned = !!(ids && ids.home != null && ids.away != null);
            if (!isSwapped || pinned) row = espnBoard.overlay(row, espn.get(String(prev.sourceId)), ids);
        }
        const set = updateFor(row, prev);
        if (!set) continue;
        if (row !== base) fromEspn++;
        ops.push({ updateOne: { filter: { id: Number(row.id) }, update: { $set: set } } });
        const detected = detectHoopsEvents(prev, Object.assign({}, prev, set));
        if (detected.length) events[Number(row.id)] = detected;
        // Read the result off the row as it now stands — a final whose score
        // was already stored by an earlier in-progress poll carries no points
        // in its (changed-only) $set.
        const hp = set.homePoints != null ? set.homePoints : prev.homePoints;
        const ap = set.awayPoints != null ? set.awayPoints : prev.awayPoints;
        if (set.status === 'final' && prev.status !== 'final'
            && hp != null && ap != null && hp !== ap) {
            newlyFinal.push({ id: Number(row.id), week: prev.week, season: prev.season, seasonType: prev.seasonType || 'regular' });
        }
    }
    if (ops.length) await HoopsGame.bulkWrite(ops, { ordered: false });
    return { rows: list.length, matched: byId.size - mismatches.length, mismatched: mismatches.length, mismatches, swapped, updated: ops.length, fromEspn, newlyFinal, events };
}

module.exports = { applyScoreboard, updateFor, behindStored };
