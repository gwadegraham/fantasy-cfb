// Basketball rosters, imported once a season from CBBD /teams/roster: each
// player's jersey, plus who he is — the ESPN id and bio the player pages need.
//
// ONE billable call answers for every team (season is required, team is
// optional): measured for 2026, 1,535 teams and 5,643 players in ~2 MB — D-I
// plus the lower divisions CBBD tracks. Every player is kept, numbered or not;
// the jersey is set only when CBBD sends one.
//
// `sourceId` is the ESPN athlete id. CBBD's own `id` (our athleteId) is NOT
// ESPN's — 0 of Duke's 15 matched — but sourceId is (15 of 15), and it was on
// all 5,583 players of the 2026-27 rosters, one per player. It keys ESPN's
// headshot CDN. Both ids follow a player through a transfer.
//
// NOT a nightly job. Numbers do not change once the season starts, so the
// import runs alongside the schedule ingest (POST /hoops/games/:season/schedule)
// the first time that ingest finds no roster on file, and never again on its
// own. A late addition is picked up by the admin re-run,
// POST /hoops/teams/:season/roster. Cost: one call a season, plus one per
// manual re-run.

const cbbd = require('./cbbd-client');
const HoopsRoster = require('../models/hoopsRoster');

const str = (v) => (v == null ? undefined : (String(v).trim() || undefined));
const int = (v) => (v == null || v === '' ? undefined : (Number.isInteger(Number(v)) ? Number(v) : undefined));

// One upsert per player. Pure, so the shape is testable without CBBD or
// Mongo. A player CBBD lists twice keeps the last row it sent.
//
// Only fields CBBD actually sent are $set, so a re-run never blanks a jersey
// or an id that an earlier import stored.
function buildOps(season, rows, now = new Date()) {
    const byId = new Map();
    for (const team of rows || []) {
        // null, not 0 — Number(null) is a valid-looking team id.
        const teamId = team && team.teamId != null ? Number(team.teamId) : NaN;
        for (const p of (team && team.players) || []) {
            // Checked for null BEFORE Number(): Number(null) is 0, a valid id.
            if (!p || p.id == null) continue;
            const athleteId = Number(p.id);
            if (!Number.isInteger(athleteId)) continue;
            const set = { season, athleteId, fetchedAt: now };
            if (Number.isFinite(teamId)) set.teamId = teamId;
            // Trimmed, never coerced: "00" and "0" are different jerseys.
            const fields = {
                name: str(p.name), jersey: str(p.jersey), sourceId: str(p.sourceId),
                firstName: str(p.firstName), lastName: str(p.lastName), position: str(p.position),
                height: int(p.height), weight: int(p.weight),
                startSeason: int(p.startSeason), endSeason: int(p.endSeason)
            };
            const h = p.hometown || {};
            const home = { city: str(h.city), state: str(h.state), country: str(h.country) };
            for (const [k, v] of Object.entries(fields)) if (v !== undefined) set[k] = v;
            for (const [k, v] of Object.entries(home)) if (v !== undefined) set['hometown.' + k] = v;
            // Listed twice (a transfer can show on both teams): the later row
            // wins, EXCEPT that an unnumbered row never erases a number — the
            // numbered row's jersey and team stand.
            const prev = byId.get(athleteId);
            const prevSet = prev && prev.updateOne.update.$set;
            if (prevSet && prevSet.jersey && !set.jersey) {
                set.jersey = prevSet.jersey;
                if (prevSet.teamId !== undefined) set.teamId = prevSet.teamId; else delete set.teamId;
            }
            byId.set(athleteId, {
                updateOne: { filter: { season, athleteId }, update: { $set: set }, upsert: true }
            });
        }
    }
    return [...byId.values()];
}

// Has a jersey: the rows the once-a-season gate counts.
const NUMBERED = { jersey: { $exists: true, $nin: [null, ''] } };
const isNumbered = (op) => !!op.updateOne.update.$set.jersey;

// The import. Throws on a CBBD failure so the caller can say which side broke.
async function importSeason(season, { now = new Date() } = {}) {
    const yr = Number(season);
    if (!Number.isInteger(yr)) throw new Error(`hoops-roster: season must be a year, got ${JSON.stringify(season)}`);
    const { data, remainingCalls } = await cbbd.cbbdGet('/teams/roster', { season: yr });
    const ops = buildOps(yr, data, now);
    // Nothing numbered yet (rosters not published for a season that has not
    // started) writes nothing, so hasSeason stays false and the next schedule
    // ingest tries again rather than this season being marked done.
    if (!ops.some(isNumbered)) {
        return { season: yr, teams: data.length, players: 0, remainingCalls,
            skippedReason: 'CBBD has no numbered players for this season yet' };
    }
    await HoopsRoster.bulkWrite(ops, { ordered: false });
    // `players` stays the NUMBERED count — what the admin pages label it.
    return { season: yr, teams: data.length, players: ops.filter(isNumbered).length, listed: ops.length, remainingCalls };
}

// A full roster numbers every D-I team: measured for 2026, 365 teams (CBBD
// lists 1,535, but only D-I ones carry players). Fewer than this is a roster
// CBBD is still publishing, so the gate stays open for the next ingest.
const FULL_ROSTER_TEAMS = 300;

// Has this season's roster been imported IN FULL? The schedule ingest's
// once-a-season gate — a read, never a CBBD call. "Any row" was not enough:
// a roster caught half-published would have closed the gate on 40 teams.
async function hasSeason(season) {
    // Numbered rows only: unnumbered players are kept now, and a roster CBBD
    // has published without numbers must leave the gate open.
    const teams = await HoopsRoster.distinct('teamId', Object.assign({ season: Number(season) }, NUMBERED));
    return teams.filter(t => t != null).length >= FULL_ROSTER_TEAMS;
}

// Copies of `players` with `jersey` set where one is on file for the season.
// Never calls CBBD. A player with no number on file comes back untouched, and
// the page shows just the name.
async function withJerseys(season, players) {
    const list = Array.isArray(players) ? players : [];
    // null, not 0, for a player with no id — the Number(null) trap above.
    const idOf = (p) => (p && p.athleteId != null && Number.isInteger(Number(p.athleteId)) ? Number(p.athleteId) : null);
    const ids = [...new Set(list.map(idOf).filter(id => id !== null))];
    if (!ids.length) return list;
    const rows = await HoopsRoster.find(Object.assign({ season: Number(season), athleteId: { $in: ids } }, NUMBERED),
        { athleteId: 1, jersey: 1, _id: 0 }).lean();
    const byId = new Map(rows.map(r => [r.athleteId, r.jersey]));
    return list.map(p => (byId.has(idOf(p)) ? Object.assign({}, p, { jersey: byId.get(idOf(p)) }) : p));
}

// Copies of ESPN's live box lines with our `athleteId` added, found by the
// ESPN id the roster keeps (sourceId). ESPN's lines carry only `espnId`; this
// is what lets a live box link to the same player page as a stored one.
// Never calls CBBD. A line already carrying an athleteId, with no espnId, or
// whose ESPN id is not on file (or is on file twice) comes back untouched.
// Returns NEW objects: the live box comes out of espn-summary's cache, and
// writing into it would change the cached copy.
async function withAthleteIds(season, players) {
    const list = Array.isArray(players) ? players : [];
    const want = [...new Set(list.filter(p => p && p.athleteId == null && p.espnId).map(p => String(p.espnId)))];
    if (!want.length) return list;
    const rows = await HoopsRoster.find({ season: Number(season), sourceId: { $in: want } },
        { athleteId: 1, sourceId: 1, _id: 0 }).lean();
    const byEspn = new Map(), twice = new Set();
    for (const r of rows) {
        if (byEspn.has(r.sourceId) && byEspn.get(r.sourceId) !== r.athleteId) twice.add(r.sourceId);
        byEspn.set(r.sourceId, r.athleteId);
    }
    return list.map(p => {
        const e = p && p.athleteId == null && p.espnId ? String(p.espnId) : null;
        return e && byEspn.has(e) && !twice.has(e) ? Object.assign({}, p, { athleteId: byEspn.get(e) }) : p;
    });
}

module.exports = { importSeason, hasSeason, withJerseys, withAthleteIds, buildOps, FULL_ROSTER_TEAMS, NUMBERED };
