// Basketball live poller (#505) — football's modules/live-poll.js, for CBBD.
//
// Basketball results used to arrive only through POST /hoops/games/refresh,
// which nothing called: in production no game would ever have gone final.
// This keeps them live on game nights; the nightly hoops-scores job runs the
// same refresh first as the safety net (modules/hoops-scores-job.js).
//
// Same shape as football's:
//   1. a games-live gate on the LOCAL schedule (0 CBBD calls), so empty days,
//      the off-season and finished slates cost nothing;
//   2. one QUOTA-FREE /scoreboard call per tick while a game is on, writing
//      scores, status, half and clock (modules/hoops-scoreboard.js), with
//      ESPN's fresher running score and clock laid over it — CBBD still
//      decides when a game is final (modules/hoops-espn-scoreboard.js);
//   3. newly final games queue in their OWN completion batch
//      (modules/completion-flush.js createCompletionFlush) and, once the cluster
//      goes quiet, the heavy pass runs once: box scores for the window
//      (2 billable calls, modules/hoops-box-score.js) and a rescore of every
//      affected week in every basketball league;
//   4. when nothing is live but finals are still queued, it drains — the gate
//      stops firing exactly when the last final lands.
//
// Registered alongside football's poller, behind the same LIVE_POLL_ENABLED.
// A JobRun is written only for a tick with a new final, a settled batch or an
// error — not for a running score moving — so a game night is a handful of
// rows, not one every 10 seconds.

const HoopsGame = require('../models/hoopsGame');
const cbbd = require('./cbbd-client');
const seasons = require('./active-season');
const scoreboard = require('./hoops-scoreboard');
const espnBoard = require('./hoops-espn-scoreboard');
const boxScore = require('./hoops-box-score');
const shotCharts = require('./hoops-shots');
const scoringPass = require('./hoops-scoring-pass');
const hoopsScoresJob = require('./hoops-scores-job');
const jobLogger = require('./job-logger');
const pushNotify = require('./push-notify');
const { createCompletionFlush } = require('./completion-flush');
const { anyGameInProgress } = require('./live-poll');
const { MAX_GAME_HOURS } = require('./game-window');

const JOB_NAME = 'hoops-live';
const flush = createCompletionFlush();

const NOT_LIVE = new Set(['final', 'postponed', 'cancelled']);

// The heavy pass for a batch of finals: box scores, then every basketball
// league rescored for each affected week. One league failing does not stop
// the others, and the box fetch failing does not stop the scoring.
async function completionWork(season, groups, nowMs) {
    const notes = [];
    let failed = null;
    const gameIds = groups.reduce((all, g) => all.concat(g.gameIds), []);
    try {
        const box = await boxScore.ingestRecent(season, { now: nowMs, gameIds });
        notes.push(box.skippedReason ? `boxes: ${box.skippedReason}` : `boxes ${box.stored}/${box.games}`);
        if (box.capped) failed = 'box window hit the 3000-row cap';
    } catch (err) {
        failed = `boxes: ${err.message}`;
        notes.push(`boxes FAILED ${err.message}`);
    }
    // Shot charts after the boxes (their completeness is checked against
    // the box). Billable, one call a game, drafted teams only; its own try,
    // so a chart never costs a box or a score.
    try {
        const shots = await shotCharts.ingestShots(season, { now: nowMs, gameIds });
        notes.push(shots.skippedReason ? `shots: ${shots.skippedReason}` : `shots ${shots.stored}/${shots.games}`);
        if (shots.error) notes.push(`shots: ${shots.failed} failed (${shots.error})`);
    } catch (err) {
        notes.push(`shots FAILED ${err.message}`);
    }
    const weeks = [...new Set(groups.map(g => Number(g.week)).filter(Number.isFinite))];
    let leagues = [];
    try {
        leagues = (await hoopsScoresJob.basketballLeagues()).filter(l => l.season === season);
    } catch (err) {
        // Nothing scored, so the batch goes back on the queue (see settle).
        return { notes: notes.concat(`leagues FAILED ${err.message}`), failed: `leagues: ${err.message}`, retry: true };
    }
    for (const { league } of leagues) {
        for (const week of weeks) {
            try {
                const out = await scoringPass.scoreHoopsWeek(league, { season, week });
                notes.push(`${league} wk${week}: ${out.games} game(s)`);
            } catch (err) {
                failed = `${league} wk${week}: ${err.message}`;
                notes.push(`${league} wk${week} FAILED ${err.message}`);
            }
        }
    }
    return { notes, failed };
}

// Take the pending batch and do the completion work. If nothing could be
// scored (the league lookup failed), the games go back on the queue: they are
// already 'final' in the database, so no later poll would ever report them as
// newly final again, and they would wait for the nightly job.
async function settle(season, nowMs) {
    const groups = flush.takePending();
    const work = await completionWork(season, groups, nowMs);
    if (work.retry) groups.forEach(g => flush.addPending(g.gameIds, { week: g.week, seasonType: g.seasonType }, nowMs));
    return { groups, work };
}

// Push alerts for this tick (#557): tip-off and crunch time from the
// scoreboard's events, and a final for each game that just finished.
//
// NOT awaited, for the reason football's doLiveUpdate gives
// (modules/score-update.js): recipients, scoring lookups and a round-trip to
// the push service per device would hold the `running` guard and skip the
// next tick. And it can never take the poller down: both notifiers catch
// their own errors, the .catch() covers a rejection anyway, and the try
// covers a synchronous throw. An alert is a nicety; the scoreboard is not.
function dispatchAlerts(applied) {
    const alertFailed = (e) => console.log(`Push: hoops alert dispatch failed: ${e && e.message}`);
    // Each in its own try, so one failing does not cost the other.
    const fire = (fn) => {
        try { Promise.resolve(fn()).catch(alertFailed); } catch (e) { alertFailed(e); }
    };
    const events = applied.events || {};
    if (Object.keys(events).length) fire(() => pushNotify.notifyHoopsEvents(events));
    const finals = applied.newlyFinal || [];
    if (finals.length) fire(() => pushNotify.notifyHoopsFinals(finals.map(g => g.id)));
}

// The same error is recorded at most once per ERROR_EVERY_MS: an outage or
// an id mismatch lasts the whole night, and one row per 10s tick would be
// ~3,000 identical red rows on the shared free-tier cluster. A different
// error, or any success, records at once.
const ERROR_EVERY_MS = 15 * 60 * 1000;
// How many mismatched games a JobRun message spells out before "+N more".
const MISMATCHES_LISTED = 3;
let lastError = null;
async function record(status, summary, nowMs = Date.now(), key = summary) {
    if (status === 'error') {
        if (lastError && lastError.key === key && nowMs - lastError.at < ERROR_EVERY_MS) return;
        lastError = { key, at: nowMs };
    } else {
        lastError = null;
    }
    const id = await jobLogger.startRun(JOB_NAME);
    await jobLogger.finishRun(id, status, summary);
}

// An ESPN outage is logged once per ERROR_EVERY_MS too. It is not a JobRun
// error: the tick still did its job from CBBD, only up to a minute slower.
let lastEspnError = null;
function noteEspnError(message, nowMs) {
    if (lastEspnError && lastEspnError.message === message && nowMs - lastEspnError.at < ERROR_EVERY_MS) return;
    lastEspnError = { message, at: nowMs };
    console.log(`hoops-live: ESPN scoreboard unavailable, CBBD only: ${message}`);
}

// One tick at a time. A completion pass (box scores, then every league and
// week rescored) can outlast the 10s cadence on the free-tier cluster; a
// second tick starting under it would write the scoreboard and score
// concurrently. A skipped tick costs nothing — the next one catches up.
let running = false;

async function run(opts = {}) {
    if (running) return { skipped: 'previous tick still running' };
    running = true;
    try {
        return await tick(opts);
    } finally {
        running = false;
    }
}

async function tick({ now = new Date() } = {}) {
    if (process.env.LIVE_POLL_ENABLED === 'false') return { skipped: 'disabled' };
    const leagues = await hoopsScoresJob.basketballLeagues();
    if (!leagues.length) return { skipped: 'no basketball leagues' };
    const season = seasons.activeSeason('basketball');
    if (season == null) return { skipped: 'no active basketball season' };

    const nowMs = now.getTime();
    const candidates = await HoopsGame.find(
        { season, status: { $nin: [...NOT_LIVE] }, startDate: { $lte: now } },
        { startDate: 1, startTimeTbd: 1, status: 1, _id: 0 }
    ).lean();
    // football's gate reads `completed`; ours is the status we just filtered on
    const inWindow = candidates.filter(g => anyGameInProgress([Object.assign({ completed: false }, g)], nowMs, MAX_GAME_HOURS));
    const live = inWindow.length > 0;

    if (!live) {
        if (!flush.pendingCount()) return { skipped: 'no game in progress' };
        const { groups, work } = await settle(season, nowMs);
        const summary = `Slate over — settled ${groups.reduce((n, g) => n + g.gameIds.length, 0)} game(s) · ${work.notes.join(' | ')}`;
        await record(work.failed ? 'error' : 'success', summary, nowMs, work.failed || summary);
        return { drained: true, summary, failed: work.failed };
    }

    let board;
    try {
        board = await cbbd.cbbdGet('/scoreboard');
    } catch (err) {
        await record('error', `scoreboard: ${err.message}`, nowMs);
        return { error: err.message };
    }
    // ESPN's fresher running numbers (modules/hoops-espn-scoreboard.js). Its
    // failure costs speed, not the tick: CBBD's board still goes through.
    const espn = await espnBoard.fetchLive(espnBoard.daysFor(inWindow));
    if (espn.error) noteEspnError(espn.error, nowMs);
    const applied = await scoreboard.applyScoreboard(board.data, { espn: espn.events });
    dispatchAlerts(applied);
    // Group new finals by week so the batch rescores the right weeks.
    const byWeek = new Map();
    for (const g of applied.newlyFinal) {
        const key = `${g.seasonType}:${g.week}`;
        if (!byWeek.has(key)) byWeek.set(key, { week: g.week, seasonType: g.seasonType, ids: [] });
        byWeek.get(key).ids.push(g.id);
    }
    for (const b of byWeek.values()) flush.addPending(b.ids, { week: b.week, seasonType: b.seasonType }, nowMs);

    const bits = [`${applied.matched} of ${applied.rows} scoreboard games matched`, `${applied.updated} updated`];
    if (applied.fromEspn) bits.push(`${applied.fromEspn} ahead on ESPN`);
    if (espn.error) bits.push(`ESPN unavailable: ${espn.error}`);
    if (applied.newlyFinal.length) bits.push(`${applied.newlyFinal.length} final`);

    const verdict = flush.shouldFlush({ nowMs });
    let failed = null;
    if (verdict.flush) {
        const { work } = await settle(season, nowMs);
        bits.push(`settled · ${work.notes.join(' | ')}`);
        failed = work.failed;
    } else if (flush.pendingCount()) {
        bits.push(`${flush.pendingCount()} pending`);
    }
    // A live night where the scoreboard matches NONE of our games is the
    // id-mismatch the scoreboard module warns about — loud, not quiet.
    if (applied.rows > 0 && applied.matched === 0) failed = failed || 'no scoreboard game matched a stored game';
    // Teams disagreeing on a matched id is the PARTIAL collision the 0-matched
    // alarm misses: those rows were skipped, and someone should know. The
    // games' ids go in the error key (a new game is a new error, not a
    // repeat) and both team pairs in the message, which is all anyone has to
    // diagnose it by: the scoreboard only ever lists the days around now.
    if (applied.mismatched) {
        const listed = applied.mismatches.slice(0, MISMATCHES_LISTED);
        const more = applied.mismatched > listed.length ? `; +${applied.mismatched - listed.length} more` : '';
        // Sorted: the scoreboard's row order is not promised, and a reorder
        // must not read as a new error.
        const ids = applied.mismatches.map(m => m.id).sort((a, b) => a - b);
        failed = failed || `${applied.mismatched} scoreboard game(s) matched an id but not its teams: ${ids.join(', ')}`;
        bits.push(`${applied.mismatched} team mismatch(es) skipped (${listed.map(m => `game ${m.id}: scoreboard ${m.scoreboard}, stored ${m.stored}`).join('; ')}${more})`);
    }
    if (applied.swapped) bits.push(`${applied.swapped} with home/away swapped`);

    const summary = bits.join(', ');
    // Recorded only when something a manager can see in the standings
    // happened — a final, a settled batch — or something went wrong. A
    // running score or clock moving is not that, and on a live night it
    // changes every tick.
    if (applied.newlyFinal.length || verdict.flush || failed) await record(failed ? 'error' : 'success', summary, nowMs, failed || summary);
    return { polled: true, summary, failed };
}

module.exports = { run, JOB_NAME, completionWork, dispatchAlerts, _flush: flush, ERROR_EVERY_MS, _resetErrors: () => { lastError = null; lastEspnError = null; } };
