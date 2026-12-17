const express = require('express');
const franchiseRepo = require('../modules/franchise-repo');
const router = express.Router();
const CfpBracket = require('../models/cfpBracket');
const CfpSchedule = require('../models/cfpSchedule');
const cfpSchedule = require('../modules/cfp-schedule');
const { deriveBracket, BracketRejected, ROUNDS } = require('../modules/cfp-bracket');
const Team = require('../models/team');
const Game = require('../models/game');
const Ranking = require('../models/ranking');
const ScoringConfig = require('../models/scoringConfig');
const { resolveConfig, overridesFromDoc, modelForLeague } = require('../modules/scoring-defaults');
const activeSeason = require('../modules/active-season');
const { FORMATS, formatForBracket, teamCountForSeason } = require('../modules/cfp-format');
const { treeFor, seedsUnder, nodesByRound, directSeeds, SLOT_PREFIX } = require('../modules/cfp-draw');

// The CFP bracket, one document per season. Scoring reads it to classify
// postseason rounds by game id instead of parsing CFBD's `notes` prose — see
// modules/cfp-bracket.js for why.
//
// cfb.js v4.3.2 has no PlayoffsApi, so the refresh uses raw fetch, the same way
// routes/games.js and routes/rankings.js call /games and /rankings.

// Getting One By Season
// The host of a first-round game: the better (lower-numbered) seed. Falls
// back to the second slot only when the seeds are missing, which is the old
// assumption and was right for the 2024-25 payloads.
function firstRoundHost(teams) {
    const seeded = (teams || []).filter(t => t && Number.isFinite(Number(t.seed)) && t.seed != null);
    if (seeded.length === 2) return Number(seeded[0].seed) <= Number(seeded[1].seed) ? seeded[0] : seeded[1];
    return (teams || [])[1] || null;
}

// Display order for a matchup card: the home team, the better (lower-numbered)
// seed, goes on the BOTTOM, scoreboard style. CFBD lists the better seed first,
// so its order is flipped here. A quarterfinal whose first-round opponent is
// still TBD keeps its bye team on the bottom too, since a bye seed outranks any
// first-round winner. Anything else unseeded keeps its stored order.
function homeOnBottom(teams) {
    const list = teams || [];
    const seedOf = t => (t && t.seed != null && Number.isFinite(Number(t.seed))) ? Number(t.seed) : null;
    if (list.length === 2 && seedOf(list[0]) != null && seedOf(list[1]) != null) {
        return seedOf(list[0]) < seedOf(list[1]) ? [list[1], list[0]] : list.slice();
    }
    const known = list.filter(Boolean);
    if (known.length === 1 && known[0].firstRoundBye) return [null, known[0]];
    return list.slice();
}

// A stored bracket only holds the games CFBD has scheduled. After selection
// that is the first-round games: CFBD lists every later game as a slot with no
// game id, and deriveBracket skips them. Without this the page drew empty
// columns and never showed the bye teams. Fills each missing game as a
// placeholder (bye team vs TBD, or TBD vs TBD) and puts every game in draw
// order (modules/cfp-draw.js), so each game lines up with the one it feeds.
// Display only: scoring reads the stored doc.
//
// `format` is the bracket's cfp-format shape; omitted, it is read off the
// participant count, and a bracket that says nothing is treated as 12 teams.
function fillBracketSlots(games, participants, format) {
    const fmt = format || formatForBracket({ participants }) || FORMATS[12];
    const bySeed = new Map((participants || []).filter(p => p && p.seed != null).map(p => [Number(p.seed), p]));
    const stored = (games || []).slice();
    const seedsIn = g => (g.teams || []).filter(t => t && t.seed != null).map(t => Number(t.seed));
    const covers = (g, seeds) => seedsIn(g).some(s => seeds.includes(s));
    // By seed first. A scheduled game whose teams are still TBD has no seeds to
    // match, so it takes the slot by CFBD's bracketSlot, else the next one of
    // its round left over; without this it was drawn as a third semifinal
    // beside two placeholders.
    const used = new Set();
    const pick = (round, seeds, slot) => {
        const free = g => g.round === round && !used.has(g);
        const g = stored.find(x => free(x) && covers(x, seeds))
            || stored.find(x => free(x) && !seedsIn(x).length && x.bracketSlot === slot)
            || stored.find(x => free(x) && !seedsIn(x).length && !/^[A-Z]+\d$/.test(String(x.bracketSlot || '')))
            || null;
        if (g) used.add(g);
        return g;
    };
    const placeholder = (round, slot, order, teams) =>
        ({ gameId: null, round, bracketSlot: slot, roundOrder: order, bowlName: null, teams });
    const out = [];

    const byRound = nodesByRound(treeFor(fmt.teamCount));
    fmt.rounds.forEach((round, ri) => {
        if (round === 'championship') {
            const ch = stored.find(g => g.round === 'championship');
            if (ch) used.add(ch);
            out.push(ch || placeholder('championship', 'CH', 1, []));
            return;
        }
        (byRound[round] || []).forEach((node, i) => {
            const slot = `${SLOT_PREFIX[round]}${i + 1}`;
            // The opening round is never a placeholder: its games are the ones
            // CFBD lists at selection, so a missing one has nothing to show.
            const g = pick(round, seedsUnder(node), ri === 0 ? null : slot);
            if (g) { out.push({ ...g, roundOrder: i + 1 }); return; }
            if (ri === 0) return;
            const bye = directSeeds(node).map(seed => bySeed.get(seed)).find(Boolean);
            out.push(placeholder(round, slot, i + 1, bye
                ? [null, { teamId: bye.teamId, school: bye.school, seed: bye.seed, firstRoundBye: true }]
                : []));
        });
    });

    // A stored game the draw could not place (an unseeded payload) is kept,
    // after the rest, rather than dropped.
    stored.forEach(g => { if (!used.has(g)) out.push(g); });
    return out;
}

router.get('/cfp/:season', async (req, res) => {
    // Answer garbage input directly instead of letting Mongo's cast failure
    // surface as a 500 in the logs.
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    try {
        const bracket = await CfpBracket.findOne({ season: req.params.season });

        if (!bracket) {
            return res.status(404).json({ message: `No CFP bracket found for season ${req.params.season}` });
        }
        res.status(200).json(bracket);
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Pull a season's bracket in one CFBD call and upsert it. Non-destructive and
// safe to re-run: matches on season, replaces the stored snapshot, never
// deletes. Re-run through the postseason as results fill in.
//
// Uses /playoffs/cfp, NOT /playoffs/cfp/games. Same one-call cost, and the
// parent states `firstRoundBye` outright — the flattened form forces deriving
// the bye from `source: null`, which is a trap worth avoiding (see
// crossCheckByes in modules/cfp-bracket.js).
// `maxAgeHours` in the body makes the call conditional: if the stored bracket is
// younger than that, answer 200 and spend NO CFBD call. Scheduled callers pass
// it; a hand-run refresh omits it and always re-pulls, so a manual backfill or a
// "something looks wrong, re-pull it" is never silently skipped.
router.post('/cfp/:season/refresh', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    const season = Number(req.params.season);
    try {
        const existing = await CfpBracket.findOne({ season: season });

        const maxAgeHours = Number(req.body && req.body.maxAgeHours);
        if (Number.isFinite(maxAgeHours) && maxAgeHours > 0 && existing && existing.retrievedAt) {
            const ageHours = (Date.now() - existing.retrievedAt.getTime()) / 3600000;
            if (ageHours < maxAgeHours) {
                return res.status(200).json({
                    season: season,
                    skipped: true,
                    reason: 'fresh',
                    ageHours: Math.round(ageHours * 10) / 10,
                    retrievedAt: existing.retrievedAt
                });
            }
        }

        const response = await fetch(`https://api.collegefootballdata.com/playoffs/cfp?year=${season}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json', 'Authorization': process.env.CFBD_API_KEY }
        });
        const data = await response.json();
        if (!response.ok) {
            return res.status(400).json({ message: (data && data.message) || `CFBD request failed (${response.status})` });
        }

        // A refused bracket is a 400, not a 500: the request worked, the payload
        // isn't something we'll score off. The caller keeps the bracket it had
        // (or none), and postseason scoring falls back to the notes path.
        let derived;
        try {
            derived = deriveBracket(data);
        } catch (err) {
            if (err instanceof BracketRejected) {
                console.log(`CFP bracket ${season} rejected:`, err.message);
                return res.status(400).json({ message: err.message, rejected: true });
            }
            throw err;
        }

        // CFBD echoes the requested year, but store the season we asked for so a
        // payload for the wrong season can't land under this one's key.
        derived.season = season;
        derived.retrievedAt = new Date();

        // REPLACE, not update: the doc is a snapshot of one CFBD response, and a
        // merge would leave stale fields behind when the new payload doesn't have
        // them — re-ingesting a completed 2025 bracket over a hypothetical
        // re-opened one would keep the old `champion` forever.
        const bracket = await CfpBracket.findOneAndReplace(
            { season: season }, derived, { upsert: true, new: true });

        console.log(`CFP bracket ${season}: ${derived.games.length} games, ${derived.participants.length} participants (${existing ? 'updated' : 'created'})`);
        return res.status(201).json({
            season: season,
            created: !existing,
            games: derived.games.length,
            participants: derived.participants.length,
            status: derived.status,
            bracket: bracket
        });
    } catch (err) {
        return res.status(500).json({ message: err.message });
    }
});

// The hand-entered QF / SF / title-game schedule (models/cfpSchedule.js). GET
// is open to members like every read here; PUT is Admin-only through the
// /playoffs gate in server.js. Times go in and come out as Eastern date + time
// strings, the way the schedule is announced; stored as UTC.
router.get('/cfp-schedule/:season', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    try {
        const season = Number(req.params.season);
        const doc = await CfpSchedule.findOne({ season }).lean();
        const bySlot = new Map(((doc && doc.slots) || []).map(e => [e.slot, e]));
        res.status(200).json({
            season,
            updatedAt: doc ? doc.updatedAt : null,
            // The 24-team field's quarterfinals pair Second Round winners (2027+).
            slots: cfpSchedule.slotsFor(season).map(s => {
                const e = bySlot.get(s.slot) || {};
                const et = cfpSchedule.utcToEastern(e.startDate);
                return {
                    slot: s.slot, label: cfpSchedule.slotLabel(s.slot, season),
                    bowlName: e.bowlName || '', date: et.date, time: et.time,
                    venue: e.venue || '', outlet: e.outlet || ''
                };
            })
        });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// Replaces the season's whole schedule with what the form sent: a row left
// blank is removed. Nothing here touches the bracket or any Game doc.
router.put('/cfp-schedule/:season', async (req, res) => {
    if (!/^\d{4}$/.test(req.params.season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }
    try {
        const season = Number(req.params.season);
        // An array is required, even an empty one: a body without it is a
        // broken request, not "clear the schedule".
        if (!req.body || !Array.isArray(req.body.slots)) {
            return res.status(400).json({ message: 'slots must be an array' });
        }
        const { slots, errors } = cfpSchedule.normalizeSlots(req.body.slots, season);
        if (errors.length) return res.status(400).json({ message: errors.join('; ') });
        const doc = await CfpSchedule.findOneAndUpdate(
            { season },
            { $set: { slots, updatedAt: new Date() } },
            { upsert: true, new: true }
        ).lean();
        res.status(200).json({ season, saved: slots.length, updatedAt: doc.updatedAt });
    } catch (err) {
        res.status(500).json({ message: err.message });
    }
});

// ---------------------------------------------------------------------------
// CFP Bracket page data — enriched bracket with franchise ownership, game
// details, venue info, and potential fantasy points per round.
//
// Pre-selection day (no CfpBracket doc, or doc has no games): projects the
// season's bracket (12 teams through 2026, 24 from 2027) from the latest CFP
// Committee rankings (AP Poll fallback).
// Post-selection day: uses the real bracket.
// ---------------------------------------------------------------------------

const AUTO_BID_CONFERENCES = ['ACC', 'Big 12', 'Big Ten', 'SEC', 'Pac-12'];
const GROUP_OF_5_CONFERENCES = [
    'American Athletic', 'Conference USA', 'Mid-American', 'Mountain West',
    'Sun Belt'
];
// The 24-team field's bids (CFP fact sheet, 9 Nov 2026): the ACC, Big Ten,
// Big 12 and SEC champions, plus the highest-ranked team from the American,
// Conference USA, MAC, Mountain West, Pac-12 or Sun Belt. The 12-team lists
// above are left as they were for the seasons they describe.
const AUTO_BID_CONFERENCES_24 = ['ACC', 'Big 12', 'Big Ten', 'SEC'];
const GROUP_OF_6_CONFERENCES_24 = [
    'American Athletic', 'Conference USA', 'Mid-American', 'Mountain West',
    'Pac-12', 'Sun Belt'
];

// The projection's format and bid lists for a season. Anything before 2027
// projects the 12-team field it always did.
function projectionRules(season) {
    return teamCountForSeason(season) === 24
        ? { fmt: FORMATS[24], auto: AUTO_BID_CONFERENCES_24, small: GROUP_OF_6_CONFERENCES_24 }
        : { fmt: FORMATS[12], auto: AUTO_BID_CONFERENCES, small: GROUP_OF_5_CONFERENCES };
}

function projectBracketFromRankings(rankedTeams, season) {
    // CFP seeding rules:
    // 1. Conference champions from the auto-bid conferences get auto bids
    //    (approximated by each conference's highest-ranked team)
    // 2. Highest-ranked smaller-conference champion gets an auto bid
    // 3. The highest-ranked remaining teams fill the field
    // 4. The top seeds get first-round byes (4 of 12, 8 of 24)
    const { fmt, auto, small } = projectionRules(season);
    const fieldSize = fmt.teamCount;

    const autoBids = [];
    const seenConferences = new Set();

    // Auto bids: highest-ranked champion from each auto-bid conference
    for (const t of rankedTeams) {
        if (autoBids.length >= auto.length && seenConferences.size >= auto.length) break;
        if (auto.includes(t.conference) && !seenConferences.has(t.conference)) {
            autoBids.push({ ...t, bidType: 'auto', conferenceChampion: true });
            seenConferences.add(t.conference);
        }
    }

    // Smaller-conference auto bid: highest-ranked champion
    let g5Bid = null;
    for (const t of rankedTeams) {
        if (small.includes(t.conference) && !auto.includes(t.conference)) {
            g5Bid = { ...t, bidType: 'auto', conferenceChampion: true };
            break;
        }
    }
    if (g5Bid) autoBids.push(g5Bid);

    const autoBidIds = new Set(autoBids.map(t => t.teamId));

    // At-large: the highest-ranked teams not already in via auto bid, up to
    // the field size
    const atLarge = [];
    for (const t of rankedTeams) {
        if (autoBids.length + atLarge.length >= fieldSize) break;
        if (!autoBidIds.has(t.teamId)) {
            atLarge.push({ ...t, bidType: 'at-large', conferenceChampion: false });
        }
    }

    // Combine and seed by rank
    const field = [...autoBids, ...atLarge]
        .sort((a, b) => a.rank - b.rank)
        .slice(0, fieldSize)
        .map((t, i) => ({ ...t, seed: i + 1, firstRoundBye: i < fmt.byeCount }));
    const bySeed = new Map(field.map(t => [t.seed, t]));
    const asTeam = (t, bye) => ({ teamId: t.teamId, school: t.school, seed: t.seed, firstRoundBye: bye });

    // Matchups from the draw (modules/cfp-draw.js), round by round. Opening-
    // round games carry both teams (lower seed first); a bye seed waits in its
    // first game against TBD; every later game names the games feeding it.
    const byRound = nodesByRound(treeFor(fieldSize));
    const slotOf = new Map();
    fmt.rounds.forEach(round => (byRound[round] || []).forEach((node, i) => {
        slotOf.set(node, round === 'championship' ? 'CHAMP' : `${SLOT_PREFIX[round]}${i + 1}`);
    }));
    const games = [];
    fmt.rounds.forEach((round, ri) => (byRound[round] || []).forEach((node, i) => {
        const g = { gameId: null, round, bracketSlot: slotOf.get(node), roundOrder: i + 1, bowlName: null };
        if (ri === 0) {
            g.teams = directSeeds(node).slice().reverse().map(s => bySeed.get(s)).filter(Boolean)
                .map(t => asTeam(t, false));
        } else {
            const feeds = [node.left, node.right].filter(n => n.seed === undefined).map(n => slotOf.get(n));
            g.feedsFrom = feeds.length === 1 ? feeds[0] : feeds;
            const bye = directSeeds(node).map(s => bySeed.get(s)).find(Boolean);
            g.teams = bye ? [null, asTeam(bye, true)] : [];
        }
        games.push(g);
    }));

    return {
        season: null,
        projected: true,
        format: fieldSize === 24 ? 'twenty_four_team_projected' : 'twelve_team_projected',
        teamCount: fieldSize,
        status: 'projected',
        champion: null,
        participants: field,
        games: games
    };
}

// The page draws the 12- and 24-team shapes (a column per round) and scores off
// their draws in modules/cfp-draw.js. A stored bracket in any other format is
// not something it can render honestly: 2023 is on file as `four_team`, and the
// page's columns, points table and bye copy were never built for it. Better to
// leave that season out of the switcher than to offer a year whose numbers are
// wrong.
//
// Keyed off teamCount rather than the `format` string so a rename of
// "twelve_team_2025" doesn't silently drop a season the page handles fine.
// A placeholder slot's teams, with the schedule's decided sides filled in.
// Only a team the placeholder didn't have: its bye team stays, and a decided
// winner fills the TBD side. A side goes in at its own index ([top, bottom],
// better seed on the bottom): a 24-team quarterfinal starts with no teams, and
// a 1 seed decided before the 8 seed's side must not be drawn on top.
function mergeScheduledSides(teams, sides) {
    const known = new Set((teams || []).filter(Boolean).map(t => Number(t.teamId)));
    const add = (sides || []).map((x, i) => [x, i])
        .filter(([x]) => x && x.teamId != null && !known.has(Number(x.teamId)));
    if (!add.length) return teams;
    const out = (teams && teams.length) ? teams.slice() : [null, null];
    add.forEach(([x, at]) => {
        const t = { teamId: x.teamId, school: x.school, seed: x.seed };
        if (!out[at]) { out[at] = t; return; }
        const i = out.findIndex(v => !v);
        if (i > -1) out[i] = t; else if (out.length < 2) out.push(t);
    });
    return out;
}

function pageCanRender(bracket) {
    if (!bracket) return false;
    const n = bracket.teamCount != null ? bracket.teamCount
        : (bracket.participants || []).length;
    return n === 12 || n === 24;
}

// The best total a franchise can still end the bracket on: what its teams have
// already banked, plus the most they can add from what's left. It accounts for
// mutual exclusivity (if two franchise teams meet, only one advances) AND for
// games that have already been played.
//
// `elimRound` is { seed: round-it-actually-lost-in }, built from the bracket's
// completed games. A node whose game is settled has no choice left in it: the
// team that really won advances and the other side is out, however many points
// the hypothetical would have been worth. Without this the page kept selling a
// finished bracket as still winnable — a completed 2025 bracket still had
// Oregon "bulldozing through the field" after it lost the semifinal 22-56.
//
// A projected bracket has no completed games, so `elimRound` is empty and every
// node falls through to the all-outcomes-open search.
//
// Returns { points, wins, elims } where:
//   wins  = [{ round, seed }]  — franchise teams winning each round
//   elims = [{ seed, round, by }] — franchise teams eliminated (and by whom)
function computeMaxFranchisePoints(franchiseSeeds, pointsByRound, model, elimRound, format) {
    const fmt = format || FORMATS[12];
    const lost = elimRound || {};
    const byeBonus = pointsByRound.quarterfinalByeBonus || 0;
    // Graham's `nationalChampionshipWin` is the one CFP rule that pays for a
    // WIN. Every other rule in both models — "CFP Quarterfinal appearance",
    // "CFP Semifinal appearance", Claunts' "National Championship appearance" —
    // pays for turning up. Crediting them to the winner instead cost a team the
    // round it went out in: 2025 Ohio State, a top-4 bye knocked out in the
    // quarterfinal, really banked 12 and was scored 0.
    const champOnWin = pointsByRound.championshipMode === 'win';

    // Banked by anyone who reaches this round's game, win or lose.
    function enterPts(round, seed) {
        if (round === 'championship' && champOnWin) return 0;
        let p = pointsByRound[round] || 0;
        // The bye bonus, in a bye seed's first game: the top 4 at the
        // quarterfinal (12 teams), the top 8 at the second round (24).
        if (round === fmt.byeEntryRound && seed <= fmt.byeCount) p += byeBonus;
        return p;
    }
    function winPts(round) {
        return (round === 'championship' && champOnWin) ? (pointsByRound.championship || 0) : 0;
    }
    // Claunts pays `cfpAppearance` for going out before the quarterfinals —
    // a first-round exit, or (24 teams) a second-round one — so losing there
    // is worth more than winning it. The search has to weigh that against
    // everything winning unlocks downstream.
    function losePts(round) {
        return (round === 'first_round' || round === 'second_round') ? (pointsByRound.first_round_loss || 0) : 0;
    }

    // Seeds under `node` that were still playing once `round` was over. Exactly
    // one of them survives a settled game; two or more means the game (or a
    // game feeding it) hasn't been played, so the outcome is still open.
    function aliveAfter(node, round) {
        return seedsUnder(node).filter(s => {
            const r = lost[s];
            return r === undefined || ROUND_ORDER[r] > ROUND_ORDER[round];
        });
    }

    function dp(node) {
        if (node.seed !== undefined) {
            return { points: 0, advancer: franchiseSeeds.has(node.seed) ? node.seed : null, wins: [], elims: [] };
        }
        const L = dp(node.left);
        const R = dp(node.right);
        const round = node.round;
        const baseWins = [...L.wins, ...R.wins];
        const baseElims = [...L.elims, ...R.elims];

        // Appearance credit is settled before the game is: it goes to every
        // franchise team that got here, whichever way the game goes.
        let entered = L.points + R.points;
        if (L.advancer !== null) entered += enterPts(round, L.advancer);
        if (R.advancer !== null) entered += enterPts(round, R.advancer);

        // This game is settled — take the result instead of searching. Note a
        // franchise team knocked out here is recorded even when the team that
        // beat it belongs to nobody, which the open branch below can't see (it
        // only ever pairs two franchise teams against each other).
        const alive = aliveAfter(node, round);
        if (alive.length === 1) {
            const won = alive[0];
            let pts = entered;
            let wins = baseWins;
            const elims = [...baseElims];
            for (const side of [L, R]) {
                if (side.advancer === null) continue;
                if (side.advancer === won) {
                    pts += winPts(round);
                    wins = [...wins, { round: round, seed: won }];
                } else {
                    pts += losePts(round);
                    elims.push({ seed: side.advancer, round: round, by: won });
                }
            }
            return {
                points: pts,
                advancer: franchiseSeeds.has(won) ? won : null,
                wins: wins,
                elims: elims
            };
        }

        const options = [];
        for (const [side, other] of [[L, R], [R, L]]) {
            if (side.advancer === null) continue;
            let pts = entered + winPts(round);
            const elims = [...baseElims];
            if (other.advancer !== null) {
                pts += losePts(round);
                elims.push({ seed: other.advancer, round: round, by: side.advancer });
            }
            options.push({
                points: pts,
                advancer: side.advancer,
                wins: [...baseWins, { round: round, seed: side.advancer }],
                elims: elims
            });
        }
        // Nobody from this franchise comes out of this game. Only on the table
        // when at most one franchise team is IN it — two of them can't both
        // lose, and under Claunts' first-round rule the search would happily
        // bank the exit bonus twice if it could.
        const inThisGame = [L, R].filter(s => s.advancer !== null);
        if (inThisGame.length <= 1) {
            options.push({
                points: entered + (inThisGame.length ? losePts(round) : 0),
                advancer: null, wins: baseWins, elims: baseElims
            });
        }

        // Highest points; on a tie prefer a team that's still alive, then the
        // better seed (lower number = the likelier run).
        let best = options[0];
        for (const o of options) {
            if (o.points > best.points) { best = o; continue; }
            if (o.points === best.points && o.advancer !== null &&
                (best.advancer === null || o.advancer < best.advancer)) best = o;
        }
        return best;
    }
    const result = dp(treeFor(fmt.teamCount));
    return { points: result.points, wins: result.wins, elims: result.elims };
}

const ROUND_LABELS_SHORT = {
    first_round: 'the First Round', second_round: 'the Second Round', quarterfinal: 'the Quarterfinals',
    semifinal: 'the Semis', championship: 'the National Championship'
};
const ROUND_ORDER = { first_round: 0, second_round: 1, quarterfinal: 2, semifinal: 3, championship: 4 };

function buildNarrative(wins, elims, seedToSchool, variantIdx) {
    // Nothing won, but the bracket has been played: every team this franchise
    // had is already out. Before results were read this branch only came up
    // pre-selection, so an empty string was fine; now it is the whole story for
    // a knocked-out franchise, and a card with no sentence at all reads as a
    // page that failed to load.
    if (!wins.length) {
        if (!elims || !elims.length) return '';
        const name = s => seedToSchool[s] || `#${s}`;
        const outs = elims
            .slice()
            .sort((a, b) => ROUND_ORDER[b.round] - ROUND_ORDER[a.round])
            .map(e => `${name(e.seed)} went out in ${ROUND_LABELS_SHORT[e.round]} to ${name(e.by)}`);
        if (outs.length === 1) return outs[0] + '.';
        return outs.slice(0, -1).join('. ') + ', and ' + outs[outs.length - 1] + '.';
    }

    const journeys = {};
    wins.forEach(w => {
        if (!journeys[w.seed]) journeys[w.seed] = [];
        journeys[w.seed].push(w.round);
    });
    Object.values(journeys).forEach(r => r.sort((a, b) => ROUND_ORDER[a] - ROUND_ORDER[b]));

    const elimMap = {};
    (elims || []).forEach(e => { elimMap[e.seed] = e; });

    const seeds = Object.keys(journeys).map(Number);
    const champion = seeds.find(s => journeys[s].includes('championship'));
    const name = s => seedToSchool[s] || `#${s}`;

    seeds.sort((a, b) => {
        if (a === champion) return 1;
        if (b === champion) return -1;
        return ROUND_ORDER[journeys[a][0]] - ROUND_ORDER[journeys[b][0]];
    });

    const parts = [];
    let vi = variantIdx || 0;
    const cycle = arr => arr[(vi++) % arr.length];

    const champPhrases = [
        s => `${s} wins the National Championship`,
        s => `${s} takes home the trophy`,
        s => `${s} captures the gold trophy`,
        s => `${s} is crowned champion`,
    ];
    const champPrefixes = [
        s => `${s} goes all the way and`,
        s => `${s} storms through the bracket and`,
        s => `${s} bulldozes through the field and`,
        s => `${s} powers through and`,
    ];
    const elimPhrases = [
        (by) => `falling to ${by}`,
        (by) => `being knocked out by ${by}`,
        (by) => `running into ${by}`,
        (by) => `bowing out against ${by}`,
    ];
    const frWinPhrases = [
        s => `${s} wins the First Round`,
        s => `${s} handles business in the First Round`,
        s => `${s} survives the First Round`,
    ];

    for (const seed of seeds) {
        const rounds = journeys[seed];
        const last = rounds[rounds.length - 1];
        const school = name(seed);
        const elim = elimMap[seed];

        if (last === 'championship') {
            const finish = cycle(champPhrases)(school);
            if (rounds.length >= 3) {
                parts.push(`${cycle(champPrefixes)(school)} ${finish.slice(school.length + 1)}`);
            } else {
                parts.push(finish);
            }
        } else if (elim) {
            const bySchool = name(elim.by);
            const exitRound = ROUND_LABELS_SHORT[elim.round];
            const elimVerb = cycle(elimPhrases)(bySchool);
            if (rounds.length === 1 && rounds[0] === 'first_round') {
                parts.push(`${cycle(frWinPhrases)(school)} before ${elimVerb} in ${exitRound}`);
            } else {
                // The round it went OUT in, not the last one it won. `last` is a
                // round the team WON, so naming it here read a round early and
                // claimed matchups the bracket forbids — "Alabama reaches the
                // Semis before bowing out against Ole Miss" for seeds 9 and 6,
                // which sit in opposite halves and can only ever meet in the
                // final.
                parts.push(`${school} reaches ${exitRound} before ${elimVerb}`);
            }
        } else {
            parts.push(`${school} advances through ${ROUND_LABELS_SHORT[last]}`);
        }
    }

    if (parts.length === 1) return parts[0] + '.';
    if (parts.length === 2) return parts[0] + ', and ' + parts[1] + '.';
    return parts.slice(0, -1).join('. ') + ', and ' + parts[parts.length - 1] + '.';
}

// Points a team earns for reaching/winning each round (per the league's config).
function buildPointsByRound(cfg, model) {
    const v = cfg.values;
    const disabled = new Set(cfg.disabled || []);
    const enabled = new Set(cfg.enabled || []);

    const pts = {
        first_round: 0,
        second_round: 0,
        quarterfinal: 0,
        semifinal: 0,
        championship: 0
    };

    if (model === 'graham') {
        if (!disabled.has('cfpFirstRound'))            pts.first_round = v.cfpFirstRound || 0;
        if (!disabled.has('cfpSecondRound'))           pts.second_round = v.cfpSecondRound || 0;
        if (!disabled.has('cfpQuarterfinal'))           pts.quarterfinal = v.cfpQuarterfinal || 0;
        if (!disabled.has('cfpSemifinal'))              pts.semifinal = v.cfpSemifinal || 0;
        if (!disabled.has('nationalChampionshipWin'))   pts.championship = v.nationalChampionship || 0;
        // Bye bonus: stacks on a bye seed's first game (QF / second round)
        if (!disabled.has('cfpQuarterfinalTop4Bonus'))  pts.quarterfinalByeBonus = v.cfpQuarterfinalTop4Bonus || 0;
        // Graham's rule is `nationalChampionshipWin` — losing the title game
        // pays nothing. Claunts' is an appearance. The DP has to know which.
        pts.championshipMode = 'win';
    } else {
        // Claunts: out before the QF → cfpAppearance, otherwise each round is its own value
        if (!disabled.has('cfpFirstRoundLoss'))         pts.first_round_loss = v.cfpAppearance || 0;
        if (!disabled.has('cfpQuarterfinal'))            pts.quarterfinal = v.cfpQuarterfinal || 0;
        if (!disabled.has('cfpSemifinal'))               pts.semifinal = v.cfpSemifinal || 0;
        if (!disabled.has('nationalChampionship'))       pts.championship = v.nationalChampionship || 0;
        pts.championshipMode = 'enter';
    }

    return pts;
}

// Max points one team could still earn from a given seed. Runs the same DP as a
// franchise summary over a one-team set, so a team's own ceiling and the
// franchise ceiling it feeds can never disagree — and so a team that has
// already been knocked out stops advertising a run it can no longer make.
function maxPointsForSeed(seed, pointsByRound, model, elimRound, format) {
    return computeMaxFranchisePoints(new Set([seed]), pointsByRound, model, elimRound, format).points;
}

// { seed: the round the team actually lost in }, from the bracket's finished
// games. Only settled games count: a game still in progress leaves both its
// teams alive, which is what the projection wants anyway.
function elimRoundsFromGames(games) {
    const out = {};
    for (const g of games || []) {
        const played = g.game && g.game.completed;
        const teams = (g.teams || []).filter(t => t && t.seed != null && t.score != null);
        if (!played || teams.length !== 2) continue;
        if (teams[0].score === teams[1].score) continue;   // no ties in the CFP, but don't guess
        const loser = teams[0].score < teams[1].score ? teams[0] : teams[1];
        out[loser.seed] = g.round;
    }
    return out;
}

// CFBD writes 'automatic' / 'at_large'; the projection below writes 'auto' /
// 'at-large'. The page renders one of them, so settle it here rather than make
// every reader know both spellings — left as-is, every real bracket labelled
// its automatic qualifiers "At-Large".
function normalizeBidType(bidType) {
    const b = String(bidType || '').toLowerCase();
    if (b === 'auto' || b === 'automatic') return 'auto';
    if (b === 'at-large' || b === 'at_large' || b === 'atlarge') return 'at-large';
    return bidType || null;
}

// Which seasons the bracket page can offer, newest first. Drives the year
// switcher, so it answers one question: what can this page actually draw?
//
// That is a stored twelve-team bracket, plus the league's own active season —
// which has no bracket at all until selection day and is served as a projection
// from the polls, so it belongs on the list whether or not a document exists.
router.get('/bracket/:league/seasons', async (req, res) => {
    try {
        const league = req.params.league;
        const active = activeSeason.seasonForLeague(league);

        const stored = await CfpBracket.find(
            {}, { season: 1, format: 1, status: 1, teamCount: 1, 'participants.teamId': 1 }
        ).lean();

        const seasons = stored
            .filter(pageCanRender)
            .map(b => ({ season: b.season, format: b.format, status: b.status, projected: false }));

        if (active != null && !seasons.some(s => s.season === Number(active))) {
            seasons.push({ season: Number(active), format: null, status: 'projected', projected: true });
        }

        seasons.sort((a, b) => b.season - a.season);
        return res.status(200).json({ league, active: active != null ? Number(active) : null, seasons });
    } catch (err) {
        return res.status(500).json({ message: err.message });
    }
});

router.get('/bracket/:season/:league', async (req, res) => {
    const season = req.params.season;
    const league = req.params.league;

    if (!/^\d{4}$/.test(season)) {
        return res.status(400).json({ message: 'Invalid season' });
    }

    try {
        const seasonNum = Number(season);
        const model = modelForLeague(league);

        // Scoring config for point values
        const cfgDoc = await ScoringConfig.findOne({ league });
        const cfg = resolveConfig(league, overridesFromDoc(cfgDoc));
        const pointsByRound = buildPointsByRound(cfg, model);

        // Users in this league for team-to-franchise mapping
        const users = await franchiseRepo.byLeagueAndSeason(league, season, { projectSeason: false });
        const teamOwnerMap = {};
        users.forEach(u => {
            const s = (u.seasons || []).find(x => String(x.season) === String(season));
            ((s && s.teams) || []).forEach(t => {
                teamOwnerMap[Number(t.id)] = {
                    userId: u._id,
                    firstName: u.firstName,
                    lastName: u.lastName,
                    color: u.color,
                    avatarUrl: u.avatarUrl,
                    franchise: (s && s.franchiseName) || u.firstName
                };
            });
        });

        // Try to load the real bracket. .lean() is load-bearing, not an
        // optimization: the enrichment below spreads participants and games
        // ({ ...p }), and spreading a Mongoose subdocument copies its internals
        // ($__parent, _doc, __parentArray) instead of its schema fields — every
        // school/seed/round comes out undefined and the whole payload balloons.
        // The projected branch already builds plain objects; this makes the two
        // paths the same shape.
        let bracket = await CfpBracket.findOne({ season: seasonNum }).lean();
        let projected = false;

        if (!bracket || !bracket.games || !bracket.games.length) {
            // Project from rankings
            const latestRanking = await Ranking.findOne(
                { season: seasonNum, seasonType: 'regular' },
                {},
                { sort: { week: -1 } }
            );

            if (!latestRanking || !latestRanking.polls || !latestRanking.polls.length) {
                return res.status(404).json({ message: 'No rankings available to project bracket' });
            }

            // Prefer CFP Committee Rankings, fall back to AP
            const cfpPoll = latestRanking.polls.find(p => p.poll === 'Playoff Committee Rankings');
            const apPoll = latestRanking.polls.find(p => p.poll === 'AP Top 25');
            const poll = cfpPoll || apPoll;

            if (!poll || !poll.ranks || !poll.ranks.length) {
                return res.status(404).json({ message: 'No usable poll found for bracket projection' });
            }

            // Match poll teams to Team docs for ids/logos
            const pollSchools = poll.ranks.map(r => r.school);
            const teamDocs = await Team.find(
                { school: { $in: pollSchools } },
                { id: 1, school: 1, mascot: 1, abbreviation: 1, conference: 1, color: 1, alt_color: 1, logos: 1 }
            );
            const teamBySchool = {};
            teamDocs.forEach(t => { teamBySchool[t.school] = t; });

            const rankedTeams = poll.ranks
                .filter(r => teamBySchool[r.school])
                .map(r => {
                    const t = teamBySchool[r.school];
                    return {
                        teamId: t.id,
                        school: t.school,
                        conference: t.conference,
                        rank: r.rank,
                        firstPlaceVotes: r.firstPlaceVotes,
                        points: r.points
                    };
                });

            // If no G5 team is ranked, fall back to SP+ ratings
            const rules = projectionRules(seasonNum);
            const hasG5 = rankedTeams.some(t =>
                rules.small.includes(t.conference) &&
                !rules.auto.includes(t.conference));
            if (!hasG5) {
                const g5Candidates = await Team.aggregate([
                    { $match: { conference: { $in: rules.small, $nin: rules.auto } } },
                    { $unwind: '$seasons' },
                    { $match: { 'seasons.season': seasonNum, 'seasons.spRating': { $ne: null } } },
                    { $sort: { 'seasons.spRating': -1 } },
                    { $limit: 1 },
                    { $project: { id: 1, school: 1, conference: 1 } }
                ]);
                const g5Doc = g5Candidates[0];
                if (g5Doc && !rankedTeams.some(rt => rt.teamId === g5Doc.id)) {
                    rankedTeams.push({
                        teamId: g5Doc.id,
                        school: g5Doc.school,
                        conference: g5Doc.conference,
                        rank: 26,
                        firstPlaceVotes: 0,
                        points: 0
                    });
                }
            }

            bracket = projectBracketFromRankings(rankedTeams, seasonNum);
            bracket.season = seasonNum;
            bracket.pollSource = cfpPoll ? 'Playoff Committee Rankings' : 'AP Top 25';
            bracket.pollWeek = latestRanking.week;
            projected = true;
        }

        const format = formatForBracket(bracket) || FORMATS[12];
        if (!projected) bracket.games = fillBracketSlots(bracket.games, bracket.participants, format);

        // Enrich bracket teams with logos, colors, and franchise ownership
        const allTeamIds = new Set();
        (bracket.participants || []).forEach(p => allTeamIds.add(p.teamId));
        (bracket.games || []).forEach(g => (g.teams || []).forEach(t => { if (t) allTeamIds.add(t.teamId); }));

        const teamDocs = await Team.find(
            { id: { $in: [...allTeamIds] } },
            { id: 1, school: 1, mascot: 1, abbreviation: 1, conference: 1, color: 1, alt_color: 1, logos: 1, location: 1 }
        );
        const teamMap = {};
        teamDocs.forEach(t => { teamMap[t.id] = t; });

        // Enrich games with Game doc data (scores, venue, date, etc.)
        const gameIds = (bracket.games || []).filter(g => g.gameId).map(g => g.gameId);
        const [gameDocs, schedule] = await Promise.all([Game.find(
            { id: { $in: gameIds } },
            { id: 1, homeId: 1, awayId: 1, homeTeam: 1, awayTeam: 1, homePoints: 1,
              awayPoints: 1, completed: 1, venue: 1, startDate: 1, startTimeTbd: 1, period: 1, clock: 1,
              situation: 1, outlet: 1, notes: 1, attendance: 1, neutralSite: 1, seasonType: 1 }
        ).lean(), projected ? null : CfpSchedule.findOne({ season: seasonNum }).lean()]);
        const gameMap = {};
        gameDocs.forEach(g => { gameMap[g.id] = g; });

        // The hand-entered schedule for every slot still without a real game
        // (models/cfpSchedule.js): bowl, kickoff, venue, TV, and a first-round
        // winner moved up into its quarterfinal once that game is final.
        const scheduledBySlot = new Map(cfpSchedule.placeholderGames({
            schedule, participants: bracket.participants, games: gameDocs,
            playoffIds: new Set(gameIds), season: seasonNum
        }).map(p => [p.slot, p]));

        const enrichedGames = (bracket.games || []).map(g => {
            const gameDoc = g.gameId ? gameMap[g.gameId] : null;
            const sched = !g.gameId ? scheduledBySlot.get(g.bracketSlot) : null;
            if (sched) {
                g = { ...g, bowlName: g.bowlName || sched.bowlName };
                g.teams = mergeScheduledSides(g.teams, sched.sides);
            }
            const teams = (g.teams || []).map(gt => {
                if (!gt) return null;
                const t = teamMap[gt.teamId] || {};
                const owner = teamOwnerMap[gt.teamId];
                return {
                    ...gt,
                    mascot: t.mascot,
                    abbreviation: t.abbreviation,
                    conference: t.conference,
                    color: t.color,
                    altColor: t.alt_color,
                    logos: t.logos,
                    owner: owner || null,
                    score: gameDoc ? (gameDoc.homeId === gt.teamId ? gameDoc.homePoints : gameDoc.awayPoints) : null
                };
            });

            // Projected FR venue: the higher seed hosts, on campus. Chosen by
            // seed, never by position: CFBD's 2026 bracket lists the higher
            // seed FIRST, and reading teams[1] put all four first-round games
            // at the visiting team's stadium. From 2027 the second round is on
            // the bye seed's campus too.
            let projectedVenue = null;
            if (!gameDoc && (g.round === 'first_round' || g.round === 'second_round') && teams.length === 2 && teams.every(Boolean)) {
                const homeTeam = firstRoundHost(teams);
                if (homeTeam) {
                    const homeTDoc = teamMap[homeTeam.teamId];
                    if (homeTDoc && homeTDoc.location && homeTDoc.location.name) {
                        projectedVenue = homeTDoc.location.name;
                    }
                }
            }

            return {
                ...g,
                teams: homeOnBottom(teams),
                feedsFrom: g.feedsFrom || null,
                projectedVenue,
                // Drawn where a real game's date, venue and TV go; `game` stays
                // null, so the card still isn't a link and never reads as live.
                scheduled: sched ? {
                    startDate: sched.startDate,
                    venue: sched.venue,
                    outlet: sched.outlet
                } : null,
                game: gameDoc ? {
                    completed: gameDoc.completed,
                    venue: gameDoc.venue,
                    startDate: gameDoc.startDate,
                    // The bracket pill prints a date off this, and a TBD
                    // kickoff's date is midnight EASTERN — a day early read
                    // anywhere west of there. See public/kickoff-day.js.
                    startTimeTbd: !!gameDoc.startTimeTbd,
                    period: gameDoc.period,
                    clock: gameDoc.clock,
                    // Down-and-distance only. lastPlay is deliberately left out:
                    // a bracket matchup is the tightest card in the app and a
                    // full play description has nowhere to go on it. The game
                    // detail page one tap away carries the prose.
                    situation: gameDoc.situation,
                    outlet: gameDoc.outlet,
                    notes: gameDoc.notes,
                    attendance: gameDoc.attendance,
                    neutralSite: gameDoc.neutralSite
                } : null
            };
        });

        // Built from the enriched games (they carry the per-team scores), so it
        // has to come after them — which is why participants are enriched below
        // rather than above.
        const elimRound = elimRoundsFromGames(enrichedGames);

        const enrichedParticipants = (bracket.participants || []).map(p => {
            const t = teamMap[p.teamId] || {};
            const owner = teamOwnerMap[p.teamId];
            return {
                ...p,
                mascot: t.mascot,
                abbreviation: t.abbreviation,
                conference: p.conference || t.conference,
                color: t.color,
                altColor: t.alt_color,
                logos: t.logos,
                bidType: normalizeBidType(p.bidType),
                // The Field table prints one rank column. A projection ranks by
                // the poll it was built from; a real bracket only ever carries
                // the committee's rank, so without this every real-bracket team
                // showed "NR" — including the ones worth seeing (2025 Tulane is
                // the 11 seed at committee rank 20).
                rank: p.rank != null ? p.rank : p.committeeRank,
                owner: owner || null,
                eliminatedIn: elimRound[p.seed] || null,
                maxPoints: maxPointsForSeed(p.seed, pointsByRound, model, elimRound, format)
            };
        });

        // Points summary per franchise — uses bracket tree DP to handle
        // mutual exclusivity (two franchise teams can't both win out)
        const franchiseSummary = {};
        enrichedParticipants.forEach(p => {
            if (!p.owner) return;
            const key = p.owner.franchise;
            if (!franchiseSummary[key]) {
                franchiseSummary[key] = {
                    ...p.owner,
                    teams: [],
                    seeds: new Set()
                };
            }
            franchiseSummary[key].teams.push({
                teamId: p.teamId,
                school: p.school,
                seed: p.seed,
                logos: p.logos,
                color: p.color
            });
            franchiseSummary[key].seeds.add(p.seed);
        });

        const seedToSchool = {};
        enrichedParticipants.forEach(p => { seedToSchool[p.seed] = p.school; });

        Object.values(franchiseSummary).forEach((f, idx) => {
            const result = computeMaxFranchisePoints(f.seeds, pointsByRound, model, elimRound, format);
            f.maxPoints = result.points;
            f.narrative = buildNarrative(result.wins, result.elims, seedToSchool, idx);
            delete f.seeds;
        });

        res.json({
            season: seasonNum,
            league,
            model,
            projected,
            pollSource: bracket.pollSource || null,
            pollWeek: bracket.pollWeek || null,
            format: bracket.format,
            // The shape the page draws: its rounds (columns), and where and
            // for how many seeds the bye bonus applies.
            cfpFormat: { teamCount: format.teamCount, rounds: format.rounds, byeCount: format.byeCount, byeEntryRound: format.byeEntryRound },
            status: bracket.status,
            champion: bracket.champion,
            pointsByRound,
            participants: enrichedParticipants,
            games: enrichedGames,
            franchiseSummary: Object.values(franchiseSummary)
                .sort((a, b) => b.maxPoints - a.maxPoints)
        });
    } catch (err) {
        console.error('Bracket route error:', err);
        res.status(500).json({ message: err.message });
    }
});

module.exports = router;
module.exports.firstRoundHost = firstRoundHost;
module.exports.homeOnBottom = homeOnBottom;
module.exports.fillBracketSlots = fillBracketSlots;
module.exports.projectBracketFromRankings = projectBracketFromRankings;
module.exports.computeMaxFranchisePoints = computeMaxFranchisePoints;
module.exports.buildPointsByRound = buildPointsByRound;
module.exports.pageCanRender = pageCanRender;
module.exports.mergeScheduledSides = mergeScheduledSides;
