// Expected-fantasy-points projection for the draft grade. For each team we
// project its season and score it through THAT league's real scoring engine
// (modules/scoring.js `evaluate`) by synthesizing games and weighting each by
// its probability — so both leagues, and any commissioner config overrides,
// fall out automatically. See .claude/plans for the full design + rationale.

const { evaluate } = require('./scoring');
const { isConferenceChampion } = require('./scoring-detectors');
const { americanToProb } = require('./cfp-odds');
const { FORMATS, teamCountForSeason, FIRST_TWENTY_FOUR_TEAM_SEASON } = require('./cfp-format');
const { marginToWinProb, calibrateToExpectedWins, winTotalDistribution, pAtLeast } = require('./win-probability');

// --- tunables ---
const HFA = 2.5;              // home-field advantage in SP+ points
const FCS_SP_GAP = 30;        // assumed SP+ deficit of an FCS (non-DB) opponent
const CONF_T = 9;             // conference-title softmax temperature
const BOWL_WIN_PROB = 0.5;    // bowls ≈ coin flips (preseason)
// Notes for the synthesized playoff games, keyed by cfp-format round code. The
// scoring detectors read these strings when there is no bracket on file.
const ROUND_NOTES = {
    first_round: 'CFP First Round', second_round: 'CFP Second Round',
    quarterfinal: 'CFP Quarterfinal', semifinal: 'CFP Semifinal',
    championship: 'CFP National Championship'
};

// The playoff the projection models for a season: 24 teams from 2027
// (seeds 1-8 bye to the Second Round), else the 12-team field it has always
// modelled. Deliberately 12, not 4, for 2023: draft grades for the backfilled
// 2023-2025 drafts were built on the 12-team model, and a projection change must
// not move a past season's grades.
function projectionFormat(season) {
    return teamCountForSeason(season) === 24 ? FORMATS[24] : FORMATS[12];
}

// --- season-value helpers (prior-season fallback, like draft-grades) ---
function seasonVal(team, season, field) {
    const seasons = (team && team.seasons) || [];
    const cur = seasons.find(s => Number(s.season) === season);
    if (cur && cur[field] != null) return cur[field];
    const prev = seasons.find(s => Number(s.season) === season - 1);
    if (prev && prev[field] != null) return prev[field];
    return null;
}
const spFor = (t, s) => seasonVal(t, s, 'spRating');
const winsFor = (t, s) => seasonVal(t, s, 'expectedWins');
const confFor = (t, s) => seasonVal(t, s, 'conference') || (t && t.conference) || null;

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

// --- ranking proxy -------------------------------------------------------
// Reuses the real AP poll if one is stored for the season; otherwise builds a
// synthetic "AP Top 25" from SP+ rank. Poll name is always 'AP Top 25' so the
// detector's findPoll matches either source (swap to real AP is then free).
// Ranked entries include each team's alternateNames so the name-join to the
// Game docs can't silently miss.
function buildRankingProxy(season, teamsById, apPoll) {
    if (apPoll && Array.isArray(apPoll.ranks) && apPoll.ranks.length) {
        return { polls: [{ poll: 'AP Top 25', ranks: apPoll.ranks }] };
    }
    const rated = Object.keys(teamsById)
        .map(id => ({ t: teamsById[id], sp: spFor(teamsById[id], season) }))
        .filter(x => x.sp != null)
        .sort((a, b) => b.sp - a.sp)
        .slice(0, 25);
    const ranks = [];
    rated.forEach((x, i) => {
        const rank = i + 1;
        ranks.push({ school: x.t.school, rank });
        (x.t.alternateNames || []).forEach(n => { if (n) ranks.push({ school: n, rank }); });
    });
    return { polls: [{ poll: 'AP Top 25', ranks }] };
}

// --- pool context (built once) ------------------------------------------
// De-vigs the CFP market across the whole pool (make-probs → Σ≈field size,
// champ → Σ=1), derives a bye probability (top 4 seeds in the 12-team field,
// top 8 in the 24-team one), and precomputes SP+ ranks + conference softmax
// denominators.
function buildPoolContext(teamsById, season) {
    const ids = Object.keys(teamsById);
    const fmt = projectionFormat(season);

    // De-vig make/champ by pool normalization.
    let sumMake = 0, sumChamp = 0;
    const rawMake = {}, rawChamp = {};
    ids.forEach(id => {
        const t = teamsById[id];
        const mo = seasonVal(t, season, 'cfpMakeOdds');
        const co = seasonVal(t, season, 'cfpChampOdds');
        if (mo != null) { rawMake[id] = americanToProb(mo); sumMake += rawMake[id]; }
        if (co != null) { rawChamp[id] = americanToProb(co); sumChamp += rawChamp[id]; }
    });
    const makeScale = sumMake > 0 ? fmt.teamCount / sumMake : 0;
    const champScale = sumChamp > 0 ? 1 / sumChamp : 0;

    const make = {}, champ = {}, seed = {};
    ids.forEach(id => {
        make[id] = rawMake[id] != null ? Math.min(0.99, rawMake[id] * makeScale) : null;
        champ[id] = rawChamp[id] != null ? rawChamp[id] * champScale : null;
    });
    // Bye prob: contenders (by de-vigged champ prob) are likeliest byes;
    // Σβ ≈ the bye count. The 12-team model never gives an independent a bye
    // (byes went to conference champions when it was written). The 24-team
    // field seeds straight off the committee ranking, so from 2027 an
    // independent (Notre Dame) can earn one.
    ids.forEach(id => {
        const t = teamsById[id];
        const indep = confFor(t, season) === 'FBS Independents';
        if (make[id] == null || (indep && fmt.teamCount === 12)) { seed[id] = 0; return; }
        seed[id] = Math.min(make[id], fmt.byeCount * (champ[id] || 0));
    });

    // SP+ national rank (1 = best) for the odds fallback.
    const spRankById = {};
    ids.map(id => ({ id, sp: spFor(teamsById[id], season) }))
        .filter(x => x.sp != null)
        .sort((a, b) => b.sp - a.sp)
        .forEach((x, i) => { spRankById[x.id] = i + 1; });

    // Conference softmax denominators (exclude independents / no-SP+).
    const confDenom = {};
    ids.forEach(id => {
        const t = teamsById[id];
        const conf = confFor(t, season), sp = spFor(t, season);
        if (!conf || conf === 'FBS Independents' || sp == null) return;
        confDenom[conf] = (confDenom[conf] || 0) + Math.exp(sp / CONF_T);
    });

    return { make, champ, seed, spRankById, confDenom, teamsById, season, fmt };
}

// Rough CFP make-prob when no market odds exist (e.g. historical seasons), by
// SP+ rank. The bands follow the field: bye-seed range, the rest of the field,
// then the next thirteen. For the 12-team field that is exactly the original
// 4 / 12 / 25 cut-offs.
function makeFallback(rank, fmt) {
    const f = fmt || FORMATS[12];
    if (rank == null) return 0.02;
    if (rank <= f.byeCount) return 0.85;
    if (rank <= f.teamCount) return 0.5;
    if (rank <= f.teamCount + 13) return 0.15;
    return 0.03;
}

// --- synthetic games -----------------------------------------------------
// Each is a DECIDED game, so each says completed: true. A rule that pays on a
// loss (Claunts' first-round exit) only fires on a final game, and would read
// a synthetic loss as "not played yet" without it.
function synthWin(game, teamId) {
    const isHome = game.homeId === teamId;
    return Object.assign({}, game, {
        homePoints: isHome ? 1 : 0,
        awayPoints: isHome ? 0 : 1,
        completed: true
    });
}

function synthResult(base, teamId, teamIsHome, won) {
    const g = Object.assign({
        id: -1, season: 0, week: 1, conferenceGame: false,
        homeId: teamIsHome ? teamId : -999, awayId: teamIsHome ? -999 : teamId,
        homeTeam: teamIsHome ? 'TEAM' : 'OPP', awayTeam: teamIsHome ? 'OPP' : 'TEAM',
        homeConference: 'X', awayConference: 'Y'
    }, base);
    const teamScored = won ? 1 : 0, oppScored = won ? 0 : 1;
    g.homePoints = teamIsHome ? teamScored : oppScored;
    g.awayPoints = teamIsHome ? oppScored : teamScored;
    g.completed = true;
    return g;
}

// `isBye` puts the team at home, which is how the detectors' notes fallback
// recognizes a bye seed's first game. The synthesized game carries a season
// only for the 24-team field: the detectors read a missing season as the
// 12-team format, which keeps every pre-2027 projection exactly as it was.
function evalPost(teamId, round, isBye, won, rankings, cfg, fmt) {
    const synthSeason = (fmt && fmt.teamCount === 24) ? FIRST_TWENTY_FOUR_TEAM_SEASON : 0;
    const g = synthResult({ season: synthSeason, seasonType: 'postseason', notes: ROUND_NOTES[round], neutralSite: round === 'championship' }, teamId, !!isBye, won);
    return evaluate(cfg.model, teamId, g, rankings, cfg);
}

// Solve the single per-round win prob q from c = m·[β·q^(n−1) + (1−β)·q^n],
// where n is the number of rounds a non-bye team must win: 4 in the 12-team
// field (c = m·[β·q³ + (1−β)·q⁴]), 5 in the 24-team one.
function solveQ(m, c, beta, nRounds) {
    const n = nRounds || 4;
    if (m <= 0) return 0;
    const cc = Math.min(c, m * 0.999);
    if (cc <= 0) return 0.001;
    let lo = 0, hi = 1;
    for (let i = 0; i < 50; i++) {
        const q = (lo + hi) / 2;
        const f = m * (beta * Math.pow(q, n - 1) + (1 - beta) * Math.pow(q, n));
        if (f < cc) lo = q; else hi = q;
    }
    return (lo + hi) / 2;
}

// Expected CFP points: probability-weighted walk of bracket outcomes. Non-bye
// teams start in the First Round; bye teams start in the round byes enter (QF
// for 12 teams, Second Round for 24) as the home side, so Graham's bye bonus
// fires. Values come from the engine.
function expectedCfpPoints(teamId, m, beta, q, rankings, cfg, fmt) {
    const f = fmt || FORMATS[12];
    const E = (round, isBye) =>
        q * evalPost(teamId, round, isBye, true, rankings, cfg, f)
        + (1 - q) * evalPost(teamId, round, isBye, false, rankings, cfg, f);
    const wNon = m * (1 - beta), wBye = m * beta;
    const rounds = f.rounds;
    const entry = rounds.indexOf(f.byeEntryRound);
    let nonBye = 0, bye = 0;
    rounds.forEach((round, i) => {
        nonBye += Math.pow(q, i) * E(round, false);
        if (i >= entry) bye += Math.pow(q, i - entry) * E(round, i === entry);
    });
    return wNon * nonBye + wBye * bye;
}

// --- per-team projection -------------------------------------------------
// opts.expectedWins: calibration target for the games passed. Omitted: the
//   team's season expected wins (the full-season draft projection). A number:
//   that target (the standings projection, before a team has played). null:
//   no calibration, the raw SP+ probabilities (the standings projection once a
//   team has played; see modules/standings-projection.js). Omitted and null
//   are deliberately different.
// opts.perGame: also return perGame [{ week, gameId, winProb, pointsIfWin }] for
//   Monte-Carlo. Carrying the game id matters because a team can play twice in
//   one API week — callers keying these by team alone lose one of the two.
function projectTeamPoints(team, teamGames, poolCtx, rankings, cfg, season, opts = {}) {
    const teamId = team.id;
    const sp = spFor(team, season);
    const mySp = sp == null ? 0 : sp;

    // 1. Regular season: expected points = Σ P(win) · points-if-win.
    //    Exclude conference-title games (modeled separately) and any non-regular.
    //    Games with a CFBD pregameWinProb use it directly; the rest fall back to
    //    the SP+ margin → calibrateToExpectedWins path.
    const reg = (teamGames || []).filter(g => g.seasonType === 'regular' && !isConferenceChampion(g));

    // Split into games with CFBD pregame WP vs those needing SP+ fallback.
    const withWP = [], withoutWP = [];
    reg.forEach(g => {
        if (g.pregameWinProb != null) withWP.push(g);
        else withoutWP.push(g);
    });

    // CFBD pregame WP is from the home team's perspective.
    const cfbdProbs = withWP.map(g => {
        const isHome = g.homeId === teamId;
        return clamp01(isHome ? g.pregameWinProb : 1 - g.pregameWinProb);
    });

    // SP+ fallback for games without CFBD pregame WP.
    const fallbackMargins = withoutWP.map(g => {
        const isHome = g.homeId === teamId;
        const oppId = isHome ? g.awayId : g.homeId;
        const opp = poolCtx.teamsById[String(oppId)];
        const oppSp = opp ? spFor(opp, season) : null;
        const effOpp = oppSp == null ? (mySp - FCS_SP_GAP) : oppSp;
        const hfa = g.neutralSite ? 0 : (isHome ? HFA : -HFA);
        return (mySp - effOpp) + hfa;
    });
    const target = opts.expectedWins !== undefined ? opts.expectedWins : winsFor(team, season);
    // Calibrate only the fallback games: subtract CFBD-sourced expected wins
    // from the target so the sportsbook anchor covers only the SP+ portion.
    const cfbdExpWins = cfbdProbs.reduce((a, b) => a + b, 0);
    const fbTarget = target == null ? null : Math.max(0.1, target - cfbdExpWins);
    const { probs: fallbackProbs } = calibrateToExpectedWins(fallbackMargins, fbTarget);

    // Merge both sets back in original reg order.
    let regular = 0, projWins = 0;
    const perGame = [], allProbs = [];
    let wpIdx = 0, fbIdx = 0;
    reg.forEach(g => {
        const hasCfbd = g.pregameWinProb != null;
        const prob = hasCfbd ? cfbdProbs[wpIdx++] : fallbackProbs[fbIdx++];
        allProbs.push(prob);
        const pts = evaluate(cfg.model, teamId, synthWin(g, teamId), rankings, cfg);
        regular += prob * pts;
        projWins += prob;
        if (opts.perGame) perGame.push({ week: g.week, gameId: g.id, winProb: prob, pointsIfWin: pts });
    });

    // 2. CFP (market odds, else SP+-rank fallback).
    let m = poolCtx.make[String(teamId)];
    let c = poolCtx.champ[String(teamId)];
    let beta = poolCtx.seed[String(teamId)] || 0;
    const fmt = poolCtx.fmt || FORMATS[12];
    if (m == null) {
        const r = poolCtx.spRankById[String(teamId)];
        m = makeFallback(r, fmt); c = m * 0.05; beta = (r != null && r <= fmt.byeCount) ? m * 0.5 : 0;
    }
    let cfp = 0;
    if (m > 0) cfp = expectedCfpPoints(teamId, m, beta, solveQ(m, c, beta, fmt.rounds.length), rankings, cfg, fmt);

    // 3. Conference title (softmax over conference SP+; independents = 0).
    let confChamp = 0;
    const conf = confFor(team, season);
    if (conf && conf !== 'FBS Independents' && sp != null && poolCtx.confDenom[conf]) {
        const pConf = Math.exp(sp / CONF_T) / poolCtx.confDenom[conf];
        const g = synthResult({ seasonType: 'regular', notes: `${conf} Championship`, neutralSite: true, conferenceGame: true, homeConference: conf, awayConference: conf }, teamId, true, true);
        confChamp = pConf * evaluate(cfg.model, teamId, g, rankings, cfg);
    }

    // 4. Bowl (non-playoff): P(≥6 wins)·(1 − P(make CFP)) × expected bowl value.
    const dist = winTotalDistribution(allProbs);
    const pBowl = pAtLeast(dist, 6) * (1 - m);
    const bowlWin = evaluate(cfg.model, teamId, synthResult({ seasonType: 'postseason', notes: 'Bowl', neutralSite: true }, teamId, true, true), rankings, cfg);
    const bowlLose = evaluate(cfg.model, teamId, synthResult({ seasonType: 'postseason', notes: 'Bowl', neutralSite: true }, teamId, true, false), rankings, cfg);
    const bowl = pBowl * (BOWL_WIN_PROB * bowlWin + (1 - BOWL_WIN_PROB) * bowlLose);

    const total = regular + cfp + confChamp + bowl;
    return { regular, cfp, confChamp, bowl, total, projWins, makeProb: m, perGame };
}

// --- absolute per-league bands ------------------------------------------
// Grades a roster on its PER-TEAM caliber, anchored to the pool:
//   eliteAvg       = projection at rank R      → "your typical team is top-R caliber"
//   replacementAvg = projection at rank L·R    → "your typical team is the last one drafted"
// A roster whose average team sits at top-R caliber earns an A; one made of
// last-drafted-caliber teams earns a D. Anchors depend only on the team pool +
// league scoring config + league size/rounds — never on who actually drafted —
// so the letter is absolute. (Averaging the literal top-R teams was rejected:
// no single roster can hold them in a snake draft, so it under-grades everyone;
// snake-slot anchors were also rejected — snake balances total value across
// seats and collapses the range.) A small window smooths rank cliffs.
function computeLeagueBands(sortedTotalsDesc, leagueSize, rounds) {
    const N = sortedTotalsDesc.length;
    const L = Math.max(2, leagueSize || 6), R = Math.max(1, rounds || 10);
    const windowAvg = (centerRank) => {
        const c = Math.min(N, Math.max(1, centerRank));
        let s = 0, n = 0;
        for (let rank = c - 2; rank <= c + 2; rank++) {
            if (rank >= 1 && rank <= N) { s += sortedTotalsDesc[rank - 1]; n++; }
        }
        return n ? s / n : 0;
    };
    return {
        eliteAvg: windowAvg(R),
        replacementAvg: windowAvg(Math.min(N, L * R))
    };
}

module.exports = {
    buildRankingProxy, buildPoolContext, projectTeamPoints, computeLeagueBands,
    // helpers reused by draft-grades / tests:
    seasonVal, spFor, winsFor, confFor, makeFallback, solveQ, expectedCfpPoints, projectionFormat,
    HFA, FCS_SP_GAP
};
