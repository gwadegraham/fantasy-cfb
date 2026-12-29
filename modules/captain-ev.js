// Football Captain by expected value.
//
// What doubling a team is worth in a week, before kickoff: its chance of
// winning × the points that win would pay × (multiplier − 1), summed over its
// games that week. The numbers come from the same projection the standings
// use (modules/standings-projection.js buildProjections), so the picker, the
// default and the projected standings all agree on which team is the best bet.
//
// The 10-season backtest (Dec 2026) found the expected-value pick beats the
// old default — the team with the best average so far — by ~7.7 points a
// season in simulation. In graham-league's real 2026 picks the gain was ~1
// point a manager: most managers already picked this way. The ones it helps
// are the managers who leave the Captain on the default.
//
// THE DEFAULT CHANGES FROM 2027 (EV_DEFAULT_FROM). Football resolves an unset
// Captain at scoring time (modules/captain.js resolveCaptain), and the scoring
// pass rescores whole seasons; switching the rule for a season already played
// would re-pick every banked default and move 2026's standings. From 2027 the
// default is computed BEFORE the games and FROZEN as a captains entry marked
// `auto: true` — as basketball does (modules/hoops-captain.js) — so a later
// rescore reads the frozen team instead of recomputing anything.
//
// It is frozen at the earlier of the lock reminder that names it
// (modules/push-notify.js) and the lock itself (freezeLockedWeeks, swept by
// the 30-minute captain-reminder job). A manual pick replaces it until the
// week locks: PATCH /users/me/captain drops the week's entry, auto or not.

const Team = require('../models/team');
const Game = require('../models/game');
const Ranking = require('../models/ranking');
const ScoringConfig = require('../models/scoringConfig');
const Franchise = require('../models/franchise');
const League = require('../models/league');
const franchiseRepo = require('./franchise-repo');
const seasons = require('./active-season');
const captainWeeks = require('./captain-weeks');
const { resolveConfig, engagementForSeason, overridesFromDoc } = require('./scoring-defaults');
const { buildRankingProxy, buildPoolContext, synthWin, spFor, HFA } = require('./draft-projection');
const { evaluate } = require('./scoring');
const { isConferenceChampion } = require('./scoring-detectors');
const { marginToWinProb } = require('./win-probability');
const { buildProjections } = require('./standings-projection');
const { findPoll } = require('./scoring-detectors');
const { captainLockMs } = require('./captain');

const EV_DEFAULT_FROM = 2027;

// A season whose default Captain is the expected-value pick (frozen), rather
// than the best average so far (resolved at scoring time).
const evDefault = (season) => Number(season) >= EV_DEFAULT_FROM;

// Frozen only for weeks that locked recently. A sweep that finds an older
// week with no entry is looking at a week the scorer has already resolved
// the old way (a missed tick across a long outage); freezing it now would
// re-pick a banked week on the next rescore.
const FREEZE_WINDOW_MS = 3 * 24 * 3600 * 1000;

const r1 = (n) => Math.round(n * 10) / 10;

// ---- pure ---------------------------------------------------------------------

// Per rostered team, what Captaining it is worth in the week.
//   slots: buildProjections' byWeek[week] — [{ teamId, games: [{ winProb, pointsIfWin }] }]
//   teamIds: the roster, in roster order (a team with no game this week gets 0)
// Returns [{ teamId, expected, games: [{ gameId, winProb, winValue }] }] in roster
// order; `expected` and `winValue` are the BONUS (× (multiplier − 1)), as the
// picker shows it. Football has no loss penalty, so a loss adds nothing.
function weekOptions(slots, teamIds, multiplier) {
    const extra = (Number(multiplier) || 2) - 1;
    const bySlot = new Map((slots || []).map(s => [Number(s.teamId), s.games || []]));
    return (teamIds || []).map(id => {
        const games = (bySlot.get(Number(id)) || []).map(g => ({
            gameId: g.gameId,
            winProb: g.winProb || 0,
            winValue: Math.max(0, g.pointsIfWin || 0) * extra
        }));
        const expected = games.reduce((a, g) => a + g.winProb * g.winValue, 0);
        return { teamId: Number(id), expected, games };
    });
}

// The best bet: highest expected bonus; a tie goes to the earlier roster
// slot, so the answer never depends on Map or sort order. A week where no
// team has anything to win still names one (the first), so the default is
// always deterministic — the same rule modules/captain.js follows.
function bestOption(options) {
    let best = null;
    (options || []).forEach(o => { if (!best || o.expected > best.expected) best = o; });
    return best ? best.teamId : null;
}

// ---- reads --------------------------------------------------------------------

// The projection inputs for one roster — the reads routes/standings.js
// footballProjections makes for a whole league, scoped to these teams.
async function projectionInputs(league, season, teamIds) {
    const [teams, cfgDoc, pollDoc, games] = await Promise.all([
        Team.find({}, {
            id: 1, school: 1, alternateNames: 1, conference: 1,
            'seasons.season': 1, 'seasons.spRating': 1, 'seasons.expectedWins': 1,
            'seasons.conference': 1, 'seasons.cfpMakeOdds': 1, 'seasons.cfpChampOdds': 1
        }).lean(),
        ScoringConfig.findOne({ league }).lean(),
        Ranking.findOne({ season, seasonType: 'regular' }).sort({ week: -1 }).lean(),
        Game.find(
            { season, seasonType: 'regular', $or: [{ homeId: { $in: teamIds } }, { awayId: { $in: teamIds } }] },
            { id: 1, season: 1, seasonType: 1, week: 1, neutralSite: 1, conferenceGame: 1, notes: 1,
              completed: 1, homeId: 1, homeTeam: 1, homeConference: 1, homePoints: 1,
              awayId: 1, awayTeam: 1, awayConference: 1, awayPoints: 1, pregameWinProb: 1 }).lean()
    ]);
    return { teams, cfgDoc, pollDoc, games };
}

// The week's options for a roster, from already-read inputs. The target
// week's games count even once finished: the value is what the team was worth
// BEFORE kickoff, and a freeze that runs late (a deploy across the lock) must
// not pick from a slate with the decided games missing.
function optionsFromInputs({ teams, cfgDoc, pollDoc, games }, { league, season, teamIds, week }) {
    const cfg = resolveConfig(league, overridesFromDoc(cfgDoc));
    const teamsById = {};
    teams.forEach(t => { teamsById[String(t.id)] = t; });
    const gamesByTeam = {};
    games.forEach(g => {
        const game = Number(g.week) === Number(week) ? Object.assign({}, g, { completed: false }) : g;
        [g.homeId, g.awayId].forEach(id => {
            if (teamIds.includes(Number(id))) (gamesByTeam[String(id)] = gamesByTeam[String(id)] || []).push(game);
        });
    });
    const rankings = buildRankingProxy(season, teamsById, findPoll(pollDoc));
    const poolCtx = buildPoolContext(teamsById, season);
    const roster = [{ _id: 'roster', seasons: [{ season, teams: teamIds.map(id => ({ id })) }] }];
    const [m] = buildProjections(roster, teamsById, gamesByTeam, cfg, rankings, poolCtx, season);
    const slots = ((m && m.byWeek && m.byWeek[week]) || []).map(s => ({ teamId: s.teamId, games: s.games.slice() }));
    // Conference title games: the season projection models them apart (a
    // softmax over the conference) and leaves them out of the weekly list,
    // but the scorer doubles a Captain's title game like any other unless the
    // league turned title week off (then it is an off week and nobody asks).
    // Valued here the same way as a regular game: CFBD's pregame number, else
    // the SP+ gap on a neutral field.
    games.filter(g => Number(g.week) === Number(week) && isConferenceChampion(g)).forEach(g => {
        [g.homeId, g.awayId].map(Number).filter(id => teamIds.includes(id)).forEach(id => {
            const isHome = Number(g.homeId) === id;
            let p;
            if (g.pregameWinProb != null) p = isHome ? g.pregameWinProb : 1 - g.pregameWinProb;
            else {
                const opp = teamsById[String(isHome ? g.awayId : g.homeId)];
                const mine = spFor(teamsById[String(id)], season), theirs = opp ? spFor(opp, season) : null;
                p = mine == null || theirs == null ? 0.5
                    : marginToWinProb((mine - theirs) + (g.neutralSite ? 0 : (isHome ? HFA : -HFA)));
            }
            let slot = slots.find(s => Number(s.teamId) === id);
            if (!slot) { slot = { teamId: id, games: [] }; slots.push(slot); }
            slot.games.push({ gameId: g.id, winProb: Math.max(0, Math.min(1, p)),
                pointsIfWin: evaluate(cfg.model, id, synthWin(g, id), rankings, cfg) });
        });
    });
    const multiplier = engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season).captainMultiplier;
    return weekOptions(slots, teamIds, multiplier);
}

// Per-team options for a manager's week: { options, best }.
async function captainOptions({ league, season, teamIds, week }) {
    const ids = (teamIds || []).map(Number);
    if (!ids.length) return { options: [], best: null };
    const inputs = await projectionInputs(league, season, ids);
    const options = optionsFromInputs(inputs, { league, season, teamIds: ids, week });
    return { options, best: bestOption(options) };
}

// ---- the frozen default -------------------------------------------------------

// The week's entry, split into the manager's pick and the frozen default.
// Same rule as basketball's (modules/hoops-captain.js pickParts): a manual
// entry wins over an auto one should both ever exist.
function pickParts(captains, week) {
    const mine = (captains || []).filter(x => Number(x.week) === Number(week) && x.teamId != null);
    const manual = mine.find(x => !x.auto);
    if (manual) return { picked: Number(manual.teamId), frozenAuto: null };
    return mine.length ? { picked: null, frozenAuto: Number(mine[0].teamId) } : { picked: null, frozenAuto: null };
}

// Persist the default for one week — ONLY if the week has no entry at all.
// The condition is in the filter, so a pick written a moment earlier, or a
// second freeze, is never overwritten. Returns true if written.
async function freezeAutoCaptain({ accountId, league, season, week, teamId }) {
    if (teamId == null) return false;
    const res = await Franchise.updateOne(
        { accountId, league, seasons: { $elemMatch: { season: Number(season), 'captains.week': { $ne: Number(week) } } } },
        { $push: { 'seasons.$.captains': { week: Number(week), teamId: Number(teamId), auto: true } } }
    );
    return !!res.modifiedCount;
}

// The lock sweep: every football league playing Captain in an EV season,
// every manager, every regular week that locked within FREEZE_WINDOW_MS with
// no entry — freeze the best bet. Returns the number of defaults written.
async function freezeLockedWeeks(nowMs = Date.now()) {
    if (!seasons.primed()) return 0;
    let frozen = 0;
    const leagues = (await League.find({}, { code: 1, status: 1, _id: 0 }).lean())
        .filter(l => l.status !== 'archived' && seasons.sportForLeague(l.code) === 'football');
    for (const { code: league } of leagues) {
        const season = seasons.seasonForLeague(league);
        if (!Number.isFinite(season) || !evDefault(season)) continue;
        const cfgDoc = await ScoringConfig.findOne({ league }, { engagementBySeason: 1 }).lean();
        if (!engagementForSeason(cfgDoc && cfgDoc.engagementBySeason, season).captainEnabled) continue;
        const offWeeks = await captainWeeks.captainOffWeeksForLeague(league, season);
        const managers = await franchiseRepo.byLeagueAndSeason(league, season, { fields: ['league', 'seasons'] });
        for (const m of managers) {
          // One manager's bad data must not stop everyone else's default.
          try {
            const entry = (m.seasons || []).find(s => Number(s.season) === Number(season));
            const teamIds = ((entry && entry.teams) || []).map(t => Number(t.id)).filter(Number.isFinite);
            if (!teamIds.length) continue;
            const games = await Game.find(
                { season, seasonType: 'regular', $or: [{ homeId: { $in: teamIds } }, { awayId: { $in: teamIds } }] },
                { week: 1, homeId: 1, awayId: 1, startDate: 1, startTimeTbd: 1, _id: 0 }).lean();
            const weeks = [...new Set(games.map(g => Number(g.week)))].filter(w => w >= 1 && w <= 16 && !offWeeks.has(w));
            let inputs = null;
            for (const week of weeks) {
                if ((entry.captains || []).some(c => Number(c.week) === week)) continue;
                const lock = captainLockMs(games.filter(g => Number(g.week) === week), teamIds);
                if (lock == null || nowMs < lock || nowMs - lock > FREEZE_WINDOW_MS) continue;
                inputs = inputs || await projectionInputs(league, season, teamIds);
                const best = bestOption(optionsFromInputs(inputs, { league, season, teamIds, week }));
                if (await freezeAutoCaptain({ accountId: m._id, league, season, week, teamId: best })) frozen++;
            }
          } catch (e) {
            console.error(`captain-ev: could not freeze for ${m._id} in ${league}: ${e && e.message}`);
          }
        }
    }
    return frozen;
}

module.exports = {
    EV_DEFAULT_FROM, FREEZE_WINDOW_MS, evDefault, r1,
    weekOptions, bestOption, optionsFromInputs, captainOptions,
    pickParts, freezeAutoCaptain, freezeLockedWeeks
};
