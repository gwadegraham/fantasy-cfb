// Forward-looking standings analytics: projected final points + Monte-Carlo
// title odds per manager. Reuses the draft-grade projection engine
// (modules/draft-projection.js), but mid-season: points already banked +
// expected points from each rostered team's REMAINING schedule + expected
// postseason. Pure (no I/O) so it's unit-testable; the route feeds it data.

const { projectTeamPoints, spFor, winsFor } = require('./draft-projection');
const { scheduleForWeeks, matchupWinProb, matchupOutcome, H2H_MAX_WEEK } = require('./h2h');

// What a team's REMAINING games are worth, once it has played one.
//
// The answer is the live SP+ rating, used raw: no calibration to a win total.
// SP+ is re-published every week (Team.seasons[].spRating, history in
// spHistory), and it already blends the preseason prior with the results so
// far. Pulling it back to a preseason number counts the prior twice.
//
// What this replaced, and why it was wrong. #440 forecast remaining wins as a
// RATE: blend the preseason pace with the pace actually played (K = 10), then
// multiply by the games left. That fixed the old subtraction bug (a 4-3 team
// out-projecting a 6-1 one), but the rate was schedule-blind. A 6-1 team that
// had beaten nobody and still had Georgia and Texas to play was asked for its
// 6-1 pace, and calibrateToExpectedWins could only spread those wins across the
// games, never lower the total. The bias tracked difficulty in every season we
// could check:
//
//   remaining wins, team-weeks from week 2 on, mean abs error / bias by schedule
//                        blend K=10            raw current rating
//   2026 weekly SP+      1.067   +0.62 harder  0.954   +0.11 harder
//                                 -0.57 easier          -0.25 easier
//   2026 pregame Elo     1.067                 0.981
//   2025 pregame Elo     1.192                 1.053
//   2024 pregame Elo     1.168                 1.091
//
// "harder"/"easier" = the remaining schedule is harder/easier than the one
// played, by more than 0.05 wins per game at the team's own rating. 2026 is
// the first season with weekly spHistory, so it is the only honest SP+ test
// (stored SP+ for earlier seasons is end-of-season and knows how they
// finished). Pregame Elo is stored per game in every season, so it stood in
// for 2024-25 to check the result was not one season's luck.
//
// Raw beat the blend at every stage of the season (2026 SP+, games played
// 1-2 / 3-4 / 5-6 / 7-8 / 9+: 1.556->1.439, 1.430->1.218, 1.136->1.024,
// 0.899->0.809, 0.577->0.520). Re-solving a rating shift so the blended pace
// held against the full schedule fixed most of the bias too (0.972), but it
// was no better than raw and kept a tuned constant, so it lost.
//
// The switch happens at a team's first completed game, a few days before the
// Tuesday enrichment job folds that game into SP+. Measured for that window by
// re-running the 2026 test on ratings one week stale: raw still won right after
// game one (1.564 -> 1.428) and at every later stage, so there is no gate.
//
// Before a team plays, its rating has no results in it, and the preseason win
// total (the market's number) is the better anchor. That is the draft-night
// projection, and it stays calibrated.
//
// Games that carry CFBD's pregameWinProb (typically the coming week) use it
// directly either way; see projectTeamPoints.

// Standard deviation, in points, of the part of a manager's POSTSEASON haul the
// projection cannot see coming.
//
// simulateTitleOdds carries postseason as a single expected value — one number
// per manager, identical in all N sims. That is a claim that a ~70-point chunk
// of the season, a third of the final score, is already settled in September,
// and it is the reason a 16-point projected gap in week 3 came out as 93% title
// odds: the only thing left to vary was the regular season, whose 99 remaining
// games average out to a standard deviation of about 8.
//
// Measured against the 30 completed manager-seasons on file (2023-2025, both
// leagues): postseason points have a pooled WITHIN-league-season standard
// deviation of 16.4. Of that, the projection already anticipates 6.2 (the spread
// of its own per-manager postseason forecasts), leaving
// sqrt(16.4^2 - 6.2^2) = 15.2 that it does not. Rounded to 15.
//
// Additive rather than proportional because that is how it was measured — the
// spread did not track roster strength in a sample this size. It is applied to
// the FORECAST portion only (postRemaining), never to banked points, which are
// known; and the forecast is floored at zero, since a postseason cannot pay out
// negative points.
//
// Three caveats for whoever revisits this.
//
// 1. 30 manager-seasons is 24 degrees of freedom, and 2024 Claunts is inflated
//    by a single 117-point postseason. The direction is solid, the magnitude is
//    worth +/- a few points.
// 2. The draw is independent of the simulated regular season, but the two are
//    not: the same teams winning out is what puts a roster in the playoff and
//    wins it bowls. A title race between two managers therefore still misses
//    2*[Cov(reg,post)] of spread, which is positive — so these odds remain
//    somewhat too confident, in the same direction as the bug this fixes. It is
//    also worth noting that 15.2 was measured against REALISED postseason
//    points, so it already contains whatever the regular season explains;
//    injecting all of it independently is a defensible approximation, not the
//    estimator that was measured.
// 3. It does not shrink as the postseason actually resolves — every sim treats
//    the bowls as equally unknown in December as in September.
//
// The zero floor also means the draw is not strictly mean-zero: truncation
// lifts the drawn mean above the forecast. At the ~70-point forecasts this
// league produces that shift is about 1e-5 points, i.e. nothing, but it grows
// once a forecast drops under ~25 (+0.3) and would matter for a roster shut out
// of the postseason entirely.
const POSTSEASON_SD = 15;

// Box-Muller standard normal. Kept local: the only randomness this module needs
// beyond Math.random() is this one draw per manager per sim.
function gaussian() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const nameOf = (u) => `${u.firstName || ''} ${u.lastName ? u.lastName[0] + '.' : ''}`.trim();
const initialsOf = (u) => (((u.firstName || '')[0] || '') + ((u.lastName || '')[0] || '')).toUpperCase();

// Count a team's wins among its already-completed regular games.
function winsSoFar(teamId, games) {
    let w = 0;
    for (const g of games) {
        if (g.seasonType !== 'regular' || g.completed !== true) continue;
        if (g.homePoints == null || g.awayPoints == null) continue;
        const isHome = g.homeId === teamId;
        if ((isHome && g.homePoints > g.awayPoints) || (!isHome && g.awayPoints > g.homePoints)) w++;
    }
    return w;
}

// Completed regular games with a score. One is enough to hand a team's
// remaining forecast to the live ratings (remainingWinsTarget).
function gamesPlayed(teamId, games) {
    let n = 0;
    for (const g of games) {
        if (g.seasonType !== 'regular' || g.completed !== true) continue;
        if (g.homePoints == null || g.awayPoints == null) continue;
        if (g.homeId === teamId || g.awayId === teamId) n++;
    }
    return n;
}

// Calibration target for a team's REMAINING schedule (see the note above).
//
// Before its first game: the preseason pace across the games left, which for
// an unplayed season is just the preseason win total. After it: null, which
// tells projectTeamPoints to use the live ratings uncalibrated. Also null when
// there is no preseason number at all.
function remainingWinsTarget(expWins, teamId, allGames, remainingCount) {
    if (!remainingCount) return 0;
    if (gamesPlayed(teamId, allGames) > 0) return null;
    if (expWins == null) return null;
    return Math.min(Math.max(expWins, 0), remainingCount);
}

// Per-manager projection for a season. gamesByTeam: { teamId: [Game] }.
function buildProjections(users, teamsById, gamesByTeam, cfg, rankings, poolCtx, season) {
    const out = [];
    for (const u of users) {
        const s = (u.seasons || []).find(x => Number(x.season) === season);
        if (!s || !Array.isArray(s.teams) || !s.teams.length) continue;   // no roster → skip
        const banked = s.cumulativeScore || 0;

        let expReg = 0, expPost = 0, remainingCount = 0;
        const perGame = [];
        // The captain doubles ONE team's week, so the flat perGame list is not
        // enough — the same week's games have to stay grouped by team.
        const byWeek = {};
        for (const rosterTeam of s.teams) {
            const team = teamsById[String(rosterTeam.id)] || rosterTeam;
            const all = gamesByTeam[String(rosterTeam.id)] || [];
            const remaining = all.filter(g => g.seasonType === 'regular' && g.completed !== true);
            remainingCount += remaining.length;
            const expWins = winsFor(team, season);
            const remExpWins = remainingWinsTarget(expWins, rosterTeam.id, all, remaining.length);
            const proj = projectTeamPoints(team, remaining, poolCtx, rankings, cfg, season,
                { expectedWins: remExpWins, perGame: true });
            expReg += proj.regular;
            expPost += proj.cfp + proj.confChamp + proj.bowl;
            const mine = [];
            (proj.perGame || []).forEach(pg => {
                perGame.push(pg);
                mine.push(pg);
                const wk = (byWeek[pg.week] = byWeek[pg.week] || []);
                let slot = wk.find(x => x.teamId === rosterTeam.id);
                if (!slot) { slot = { teamId: rosterTeam.id, games: [] }; wk.push(slot); }
                slot.games.push(pg);
            });
        }

        out.push({
            userId: String(u._id), name: nameOf(u), franchise: s.franchiseName || null,
            avatarUrl: u.avatarUrl || null, initials: initialsOf(u), color: u.color || null,
            banked: Math.round(banked),
            projectedFinal: Math.round(banked + expReg + expPost),
            postExpected: banked + expPost,   // banked + the postseason forecast
            // The forecast half of postExpected, split out so the sim can put
            // POSTSEASON_SD of uncertainty on it without disturbing banked points.
            postRemaining: expPost,
            perGame, byWeek, remainingCount,
            expCaptain: 0, expH2H: 0
        });
    }
    return out;
}


// --- engagement terms (Captain + H2H) ------------------------------------
//
// graham-league 2026 runs both, and banked points already include them — the
// scoring job applies them week by week. The FORWARD half of the projection did
// not, which understated every manager by 35-50 points, roughly a fifth of the
// projected total. Neither term moves the ranking much (both scale with roster
// quality), but "Projected final points" has to mean what it says.
//
// Both are regular-season only, matching modules/scoring.js: the captain is
// explicitly skipped in the postseason, and the H2H schedule stops at
// H2H_MAX_WEEK.

// One simulated result for a game: pointsIfWin on a win, pointsIfLoss (0
// unless penalised) on a loss. One Math.random() per game either way, so
// football's draw sequence is unchanged.
const drawPoints = (g) => (Math.random() < g.winProb ? g.pointsIfWin : (g.pointsIfLoss || 0));
// What doubling a game can add: its positive points only. pointsIfLoss is
// basketball's opt-in bad-loss penalty (modules/hoops-projection.js); football
// entries carry none. A captained team's
// penalised loss counts once, never N× (modules/captain.js captainWeeklyBonus).
const expCaptainGain = (g) => (g.winProb || 0) * Math.max(0, g.pointsIfWin || 0)
    + (1 - (g.winProb || 0)) * Math.max(0, g.pointsIfLoss || 0);

// Expected points a manager's captain adds in one week.
//
// A manager picks BEFORE kickoff, so the choice is the team with the highest
// expected gain; the bonus is that team's realised positive points. The
// expectation of the bonus is therefore that team's expected gain — no simulation, and
// no peeking at results. (Taking the best team after the fact would be worth
// ~10 more points a season, which is the luck in the mechanic, not the skill.)
// A captained team that loses scores nothing, which falls out of the per-game
// probabilities: every regular-season rule requires a win.
function expectedCaptainWeek(teamsThisWeek, multiplier) {
    // Basketball's bad-loss penalty is not doubled, so a captain can only
    // add: the best option is the one whose WINS are worth most, and a week
    // with nothing to win adds 0. Football has no penalty, so its answer is
    // unchanged.
    let best = 0;
    (teamsThisWeek || []).forEach(t => {
        let exp = 0;
        (t.games || []).forEach(g => { exp += expCaptainGain(g); });
        if (exp > best) best = exp;
    });
    return best * ((multiplier || 2) - 1);
}

// Expected captain points across a manager's whole remaining schedule.
// `maxWeek` (optional) stops it at the last week the Captain covers —
// basketball's mode weeks end before its trailing stragglers. Football
// passes none and covers every week, as before.
//
// `captainWeek` (optional, { [week]: teamId }) is the captain ALREADY
// chosen for a week under way (attachBankedWeeks): that team's remaining
// games are what gets doubled, not whichever team would be best now. A
// week whose captain has no game left adds nothing more (its bonus so far
// is banked).
// `offWeeks` (optional Set): football weeks with no Captain at all
// (modules/captain-weeks.js — title week if turned off, Army–Navy).
function expectedCaptain(byWeek, multiplier, maxWeek, captainWeek, offWeeks) {
    let total = 0;
    Object.keys(byWeek || {}).forEach(w => {
        if (maxWeek && Number(w) > maxWeek) return;
        if (offWeeks && offWeeks.has(Number(w))) return;
        const fixed = captainWeek && captainWeek[w] !== undefined ? captainWeek[w] : undefined;
        if (fixed !== undefined) {
            const t = (byWeek[w] || []).find(x => Number(x.teamId) === Number(fixed));
            total += t ? expectedCaptainWeek([t], multiplier) : 0;
            return;
        }
        total += expectedCaptainWeek(byWeek[w], multiplier);
    });
    return total;
}

// The week under way: what each manager has already banked in it, and the
// captain already chosen, attached to the managers in place.
//
// byWeek holds only the games still to play, so without this a week half
// played is decided on its remaining games alone — on the dev league, a
// manager leading 13-0 mid-week projected as a 26% favourite while the
// matchup card (which counts the finished games) said 99%. Only the
// league's CURRENT week is attached: the first week anyone still has a game
// in. A later week can carry a seeded zero row, and its captain is not set.
//
// users: the projection managers WITH their season's weeklyScore + captains
//   (franchise-repo projectionManagers { weekly: true }).
// weekBase(entry): the matchup total of a stored week row (h2h
//   baseWeekScore for football, hoops-h2h modeWeekBase for basketball) —
//   the captain's banked bonus included, the H2H bonus excluded.
// captainOf(seasonEntry, week): the captain for that week as the scorer
//   resolves it, or null when the Captain is off.
function attachBankedWeeks(managers, users, season, { weekBase, captainOf } = {}) {
    const weeks = managers.flatMap(m => Object.keys(m.byWeek || {}).map(Number));
    if (!weeks.length) return managers;
    const current = Math.min(...weeks);
    const byId = {};
    (users || []).forEach(u => { byId[String(u._id)] = u; });
    managers.forEach(m => {
        const u = byId[m.userId];
        const s = u && (u.seasons || []).find(x => Number(x.season) === Number(season));
        if (!s) return;
        const rows = (s.weeklyScore || []).filter(e => e && e.season !== 'postseason' && Number(e.week) === current);
        if (!rows.length) return;
        m.bankedWeek = { [current]: rows.reduce((sum, e) => sum + (weekBase ? weekBase(e) : (e.score || 0)), 0) };
        const cap = captainOf ? captainOf(s, current) : null;
        if (cap != null) m.captainWeek = { [current]: Number(cap) };
    });
    return managers;
}

// A certain number of points as a matchupWinProb entry (pointsIfWin is
// floored at 0, so a negative total rides as a certain loss).
const certain = (v) => (v >= 0 ? { winProb: 1, pointsIfWin: v } : { winProb: 0, pointsIfWin: 0, pointsIfLoss: v });

// The captain's team index in a week's list: the one already chosen when
// the week is under way (-1 if it has no game left), else the best expected.
function captainIndex(list, fixed) {
    if (fixed !== undefined) return list.findIndex(t => Number(t.teamId) === Number(fixed));
    let bestIdx = -1, bestExp = -Infinity;
    list.forEach((t, i) => {
        let exp = 0;
        (t.games || []).forEach(g => { exp += expCaptainGain(g); });
        if (exp > bestExp) { bestExp = exp; bestIdx = i; }
    });
    return bestIdx;
}

// Expected H2H bonus per manager over the remaining weeks.
//
// Zero-sum by construction: each week pairs managers off and pays only the
// higher weekly total, so a six-manager league awards at most 3 x winBonus a
// week however well everyone plays. The pairing schedule is POSITIONAL, so the
// id list and its order must match what the scoring job uses (pinnedH2HIds) or
// the matchups are not the ones that will actually be played.
//
// `scheduleWeeks` (optional) is the season's WHOLE H2H week list, which the
// round robin is numbered over. The real schedule (h2h computeH2HAwards)
// pairs week w by its position in that full list; pairing only the weeks
// still to play would shift every projected opponent by the weeks already
// done. Basketball passes its mode weeks. Football passes none and keeps
// its existing pairing (see the PR 5 notes: football has the same shift).
//
// `exact` (optional) is the matchup as the scorer settles it, and what the
// matchup card shows:
//   - the week under way counts what each side has already banked
//     (m.bankedWeek) and doubles the captain already chosen (m.captainWeek);
//     other weeks double the best-expected team, as the simulation does
//   - a tie pays tieBonus to both (matchupOutcome), not half a win each
// Off, it is the original estimate: remaining games only, no captain, and
// ties split as half a win — which pays a tie as winBonus / 2 apiece.
function expectedH2H(managers, ids, weeks, winBonus, tieBonus, scheduleWeeks, exact, captain) {
    const out = {};
    (ids || []).forEach(id => { out[id] = 0; });
    if (!ids || ids.length < 2 || !weeks.length) return out;

    const byId = {};
    managers.forEach(m => { byId[m.userId] = m; });
    const schedule = scheduleForWeeks(ids, scheduleWeeks || weeks);

    // A manager's entries for week w, under `exact`: banked so far, plus the
    // remaining games with the captain's doubled.
    const exactEntries = (m, w) => {
        const list = (m.byWeek || {})[w] || [];
        const mult = captain && captain.enabled && !(captain.maxWeek && w > captain.maxWeek) ? (captain.multiplier || 2) : 1;
        const fixed = m.captainWeek && m.captainWeek[w] !== undefined ? m.captainWeek[w] : undefined;
        const pick = mult > 1 ? captainIndex(list, fixed) : -1;
        const out2 = [];
        list.forEach((t, i) => (t.games || []).forEach(g => {
            if (i !== pick) { out2.push(g); return; }
            // The penalty rides undoubled (captainWeeklyBonus).
            const e = { winProb: g.winProb, pointsIfWin: (g.pointsIfWin || 0) * mult };
            if (g.pointsIfLoss != null) e.pointsIfLoss = g.pointsIfLoss;
            out2.push(e);
        }));
        const banked = m.bankedWeek && m.bankedWeek[w];
        if (banked) out2.push(certain(banked));
        return out2;
    };

    weeks.forEach(w => {
        (schedule[w] || []).forEach(([a, b]) => {
            const ma = byId[a], mb = byId[b];
            if (!ma || !mb) return;
            if (exact) {
                const o = matchupOutcome(exactEntries(ma, w), exactEntries(mb, w));
                if (!o) return;
                out[a] += winBonus * o.win + tieBonus * o.tie;
                out[b] += winBonus * o.loss + tieBonus * o.tie;
                return;
            }
            const flat = (m) => ((m.byWeek || {})[w] || []).flatMap(t => t.games || []);
            const prob = matchupWinProb(flat(ma), flat(mb));
            if (!prob) return;
            // matchupWinProb folds ties into each side at half weight, so a
            // tie is paid here as half a win apiece, whatever tieBonus is.
            // `exact` (above) pays the configured tie bonus instead.
            const pA = prob.a, pB = prob.b;
            out[a] += winBonus * pA;
            out[b] += winBonus * pB;
        });
    });
    return out;
}

// Attach both engagement terms to already-built managers, in place. `engagement`
// is the season's resolved entry (see modules/scoring-defaults). Returns the
// same array so callers can chain.
function applyEngagement(managers, engagement, opts = {}) {
    const eng = engagement || {};
    if (eng.captainEnabled) {
        managers.forEach(m => {
            m.expCaptain = expectedCaptain(m.byWeek, eng.captainMultiplier, opts.captainMaxWeek, opts.h2hExact ? m.captainWeek : undefined, opts.captainOffWeeks);
            m.projectedFinal = Math.round(m.projectedFinal + m.expCaptain);
        });
    }
    if (eng.h2hEnabled) {
        const weeks = [...new Set(managers.flatMap(m => Object.keys(m.byWeek || {}).map(Number)))]
            .filter(w => w <= (opts.maxWeek || H2H_MAX_WEEK))
            .sort((a, b) => a - b);
        const ids = (opts.pinnedIds && opts.pinnedIds.length)
            ? opts.pinnedIds.filter(id => managers.some(m => m.userId === id))
            : managers.map(m => m.userId);
        const h = expectedH2H(managers, ids, weeks, eng.h2hWinBonus || 0, eng.h2hTieBonus || 0, opts.scheduleWeeks, !!opts.h2hExact,
            { enabled: !!eng.captainEnabled, multiplier: eng.captainMultiplier, maxWeek: opts.captainMaxWeek });
        managers.forEach(m => {
            m.expH2H = h[m.userId] || 0;
            m.projectedFinal = Math.round(m.projectedFinal + m.expH2H);
        });
    }
    return managers;
}

// Light Monte-Carlo: sim the remaining regular games N times, draw each
// manager's postseason haul around its forecast (see POSTSEASON_SD), and count
// how often each finishes 1st. Ties split the championship credit. Returns
// titleOdds (0..1) keyed by userId.
//
// The postseason draw is what keeps the odds honest early in the year. Without
// it the only thing that varied was ~99 regular-season games, which average out
// to a standard deviation of about 8 points, so any projected gap wider than
// ~15 read as a near-certainty in week 3.
//
// Two paths. Without engagement the games are independent draws and order does
// not matter, so the flat perGame list is simulated directly. With Captain or
// H2H switched on the week structure becomes load-bearing — the captain doubles
// one team's week, and H2H compares two managers' weekly totals — so the sim
// walks week by week instead. The totals and the odds then come from the same
// model, rather than the tile including engagement points the odds ignore.
function simulateTitleOdds(managers, N, opts = {}) {
    N = N || 5000;
    const eng = opts.engagement || {};
    const weekly = !!(eng.captainEnabled || eng.h2hEnabled)
        && managers.some(m => m.byWeek && Object.keys(m.byWeek).length);

    const wins = {};
    managers.forEach(m => { wins[m.userId] = 0; });

    let weeks = [], schedule = {}, captainPick = {};
    if (weekly) {
        weeks = [...new Set(managers.flatMap(m => Object.keys(m.byWeek || {}).map(Number)))].sort((a, b) => a - b);
        if (eng.h2hEnabled) {
            const ids = (opts.pinnedIds && opts.pinnedIds.length)
                ? opts.pinnedIds.filter(id => managers.some(m => m.userId === id))
                : managers.map(m => m.userId);
            const h2hWeeks = weeks.filter(w => w <= (opts.maxWeek || H2H_MAX_WEEK));
            // Numbered over the whole season when the caller says what it is
            // (see expectedH2H), so these are the matchups actually played.
            const full = opts.scheduleWeeks ? scheduleForWeeks(ids, opts.scheduleWeeks) : null;
            schedule = full ? Object.fromEntries(h2hWeeks.map(w => [w, full[w] || []])) : scheduleForWeeks(ids, h2hWeeks);
        }
        // The captain is chosen before kickoff, so which team gets doubled is
        // fixed per week and does NOT vary between sims. Resolve it once.
        managers.forEach(m => {
            const perWeek = {};
            weeks.forEach(w => {
                const list = (m.byWeek || {})[w] || [];
                let bestIdx = -1, bestExp = -Infinity;
                list.forEach((t, i) => {
                    let exp = 0;
                    (t.games || []).forEach(g => { exp += expCaptainGain(g); });
                    if (exp > bestExp) { bestExp = exp; bestIdx = i; }
                });
                // No Captain past the last week it covers (basketball).
                perWeek[w] = (opts.captainMaxWeek && w > opts.captainMaxWeek) ? -1 : bestIdx;
                // Nor in a no-Captain week (football title week / Army–Navy).
                if (opts.captainOffWeeks && opts.captainOffWeeks.has(Number(w))) perWeek[w] = -1;
                // A week under way already has its captain (h2hExact; see
                // attachBankedWeeks): that team, or none if it is done.
                if (opts.h2hExact && perWeek[w] !== -1 && m.captainWeek && m.captainWeek[w] !== undefined) {
                    perWeek[w] = captainIndex(list, m.captainWeek[w]);
                }
            });
            captainPick[m.userId] = perWeek;
        });
    }

    // Managers built by anything other than buildProjections (unit tests, and any
    // future caller) carry no postRemaining, so they get no postseason draw and
    // behave exactly as before.
    const postSd = opts.postseasonSd == null ? POSTSEASON_SD : opts.postseasonSd;

    for (let s = 0; s < N; s++) {
        const total = {};
        managers.forEach(m => {
            const forecast = m.postRemaining || 0;
            // Basketball samples March per team (modules/hoops-march-sim.js,
            // mean = forecast); football draws its measured normal.
            const drawn = m.postSample ? m.postSample()
                : (postSd && forecast)
                    ? Math.max(0, forecast + postSd * gaussian())
                    : forecast;
            total[m.userId] = m.postExpected - forecast + drawn;
        });

        if (!weekly) {
            managers.forEach(m => {
                for (const g of m.perGame) total[m.userId] += drawPoints(g);
            });
        } else {
            for (const w of weeks) {
                const weekTotal = {};
                for (const m of managers) {
                    const list = (m.byWeek || {})[w] || [];
                    let sum = 0, captained = 0;
                    const pick = captainPick[m.userId][w];
                    // Plain loops, not forEach: a basketball season is ~2,000
                    // games a sim across a league (football's ~100), and
                    // this is the innermost loop of 20,000 sims. Same order,
                    // same draws.
                    for (let i = 0; i < list.length; i++) {
                        const gs = list[i].games || [];
                        let ts = 0, pos = 0;
                        for (let k = 0; k < gs.length; k++) {
                            const g = gs[k];
                            const v = Math.random() < g.winProb ? g.pointsIfWin : (g.pointsIfLoss || 0);
                            ts += v;
                            if (v > 0) pos += v;
                        }
                        sum += ts;
                        if (i === pick) captained = pos;   // only its positive points double; a penalty counts once
                    }
                    if (eng.captainEnabled) sum += captained * ((eng.captainMultiplier || 2) - 1);
                    // The matchup counts what is already banked this week
                    // (h2hExact); the season total does not — it is in
                    // postExpected through the banked score already.
                    weekTotal[m.userId] = (opts.h2hExact && m.bankedWeek && m.bankedWeek[w]) ? sum + m.bankedWeek[w] : sum;
                    total[m.userId] += sum;
                }
                (schedule[w] || []).forEach(([a, b]) => {
                    if (weekTotal[a] == null || weekTotal[b] == null) return;
                    if (weekTotal[a] > weekTotal[b]) total[a] += eng.h2hWinBonus || 0;
                    else if (weekTotal[b] > weekTotal[a]) total[b] += eng.h2hWinBonus || 0;
                    else { total[a] += eng.h2hTieBonus || 0; total[b] += eng.h2hTieBonus || 0; }
                });
            }
        }

        let best = -Infinity, leaders = [];
        managers.forEach(m => {
            const v = total[m.userId];
            if (v > best + 1e-9) { best = v; leaders = [m.userId]; }
            else if (Math.abs(v - best) <= 1e-9) leaders.push(m.userId);
        });
        const share = 1 / leaders.length;
        leaders.forEach(id => { wins[id] += share; });
    }
    const odds = {};
    managers.forEach(m => { odds[m.userId] = wins[m.userId] / N; });
    return odds;
}

module.exports = { buildProjections, simulateTitleOdds, winsSoFar, gamesPlayed, remainingWinsTarget,
                   expectedCaptainWeek, expectedCaptain, expectedH2H, applyEngagement, attachBankedWeeks,
                   POSTSEASON_SD };
