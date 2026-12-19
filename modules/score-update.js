const { internalFetch } = require('./internal-api');
const { activeSeason } = require('./active-season');

// Configure CFB Data
const CFBD_API_KEY = process.env.CFBD_API_KEY;
var cfb = require('cfb.js');
var defaultClient = cfb.ApiClient.instance;
var ApiKeyAuth = defaultClient.authentications['ApiKeyAuth'];
ApiKeyAuth.apiKey = CFBD_API_KEY;

const Game = require('../models/game');
const { getCalendar } = require('./cfbd-calendar');
const { needsCfpRefresh, REFRESH_INTERVAL_MS } = require('./rankings-freshness');

// Last committee re-pull ATTEMPT per season-week, success or not. fetchedAt only
// moves when a pull succeeds, so without this a CFBD outage or 429 would retry
// the billable call on every 30s live-poll tick until it recovered.
const _cfpRepullAttempts = new Map();
function cfpRepullDue(doc, season, week, now = Date.now()) {
    if (!needsCfpRefresh(doc, week, now)) return false;
    const key = season + '-' + week;
    const last = _cfpRepullAttempts.get(key);
    if (last && now - last < REFRESH_INTERVAL_MS) return false;
    _cfpRepullAttempts.set(key, now);
    return true;
}
const retrieveGamesModule = require('./retrieve-games.js');
const scoringModule = require('./scoring.js');
const teamScoringModule = require('./team-scoring.js');
const recordsModule = require('./records.js');
const bettingModule = require('./betting.js');
const { updateFromScoreboard } = require('./scoreboard');
const { ingestBoxScores } = require('./box-scores');
const { ingestPlayerStats } = require('./player-box-scores');
const completionFlush = require('./completion-flush');
const pushNotify = require('./push-notify');

// Distinct postseason weeks present in a mass-pull result, ascending. The
// 12-team CFP spreads across several postseason weeks and scoring keys entries
// by (season, week), so we score each one. Falls back to [1] when no weeks are
// present (e.g. schedule not loaded yet) to preserve the historical behavior.
function postseasonWeeksToScore(massResult) {
    const games = [].concat((massResult && massResult.newGames) || [], (massResult && massResult.existingGames) || []);
    const weeks = [...new Set(games.map(g => g.week).filter(w => w != null))].sort((a, b) => a - b);
    return weeks.length ? weeks : [1];
}

// At most one bracket pull per day. The facts scoring reads — which game is which
// round, the seeds, the first-round byes — are fixed when the bracket publishes on
// selection day; only `outcome` / `champion` move as games finish, and nothing
// reads those yet. So a daily pull is plenty, and the alternative is expensive:
// EVERY caller of runFullUpdate hits this, including the game-day live poller
// (modules/live-poll.js), which fires every 10 minutes while a postseason game is
// live and budgets itself at ~1 CFBD call per poll.
const BRACKET_MAX_AGE_HOURS = 24;

// How early to start looking, relative to the first postseason game. The bracket
// publishes on Selection Sunday, which lands BEFORE the postseason calendar
// window opens — in 2026, ~Dec 6 against a window that opens Dec 12. Waiting for
// the window would leave it unfetched for its first six days, so we start
// checking two weeks out and let the pull itself discover when it's live.
const BRACKET_LOOKAHEAD_DAYS = 14;

// How long to keep asking after the postseason window's end. CFBD names the
// national `champion` only once the title game is final, and the Season Recap
// (modules/full-season-recap.js) opens on that field — a window that shut at
// the last kickoff would never see it. A few daily calls, then quiet.
const BRACKET_TAIL_DAYS = 3;

// Is it worth asking CFBD for the bracket yet? True from BRACKET_LOOKAHEAD_DAYS
// before the first postseason game through BRACKET_TAIL_DAYS after the last one —
// so it covers selection day, the whole bowl/CFP run, the champion landing, and
// nothing else in the year.
//
// Deliberately NOT derived from resolveCurrentWeek. That answers "which week is it
// now", and on selection weekend the correct answer is still the regular season —
// this needs the different question "how close is the postseason", which is a
// lookahead the current-week resolver can't express. So it reads the postseason
// entry's own window instead.
function bracketWindowOpen(calendar, now, lookaheadDays = BRACKET_LOOKAHEAD_DAYS) {
    if (!Array.isArray(calendar)) return false;
    const post = calendar.find(w => w && w.seasonType === 'postseason' && w.firstGameStart);
    if (!post) return false;

    const start = new Date(post.firstGameStart).getTime();
    if (!Number.isFinite(start)) return false;
    const t = now.getTime();
    if (t < (start - lookaheadDays * 86400000)) return false;

    // An unusable end date leaves the window open rather than closed — better to
    // spend the daily call than to silently stop pulling mid-tournament.
    const end = new Date(post.lastGameStart).getTime();
    return !Number.isFinite(end) || t <= end + BRACKET_TAIL_DAYS * 86400000;
}

// Last time we ASKED, whatever the answer. The route's maxAgeHours check compares
// against a stored bracket, so it can't throttle the pre-release period when
// there's nothing stored yet — and that period includes conference championship
// Saturday, when the live poller is firing every 10 minutes. In-process is enough:
// the jobs run inside the one long-lived web dyno (see modules/cfbd-calendar.js),
// and if it restarts, the route's stored-age check covers the post-release case.
let lastBracketAttemptMs = 0;
function resetBracketThrottle() { lastBracketAttemptMs = 0; }

// Refreshes the season's CFP bracket — one CFBD call, at most once a day, and only
// inside the bracket window, so it costs nothing outside December/January.
//
// Never throws. Before selection day there's no bracket to store and the refresh
// answers 400; that's the normal state for the first stretch of the window, not a
// failure worth aborting a scoring run over. Postseason scoring reads the
// bracket when it's there and falls back to CFBD's game notes when it isn't.
async function refreshCfpBracket(season) {
    const gapMs = BRACKET_MAX_AGE_HOURS * 3600000;
    if (lastBracketAttemptMs && (Date.now() - lastBracketAttemptMs) < gapMs) {
        return { skipped: true, reason: 'asked recently' };
    }
    lastBracketAttemptMs = Date.now();

    try {
        const response = await internalFetch(`${process.env.URL}/playoffs/cfp/${season}/refresh`, {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ maxAgeHours: BRACKET_MAX_AGE_HOURS })
        });
        const data = await response.json();
        if (response.status == 201) {
            console.log(`✅ CFP bracket refreshed: ${data.games} games (${data.status})`);
        } else if (data && data.skipped) {
            console.log(`CFP bracket already ${data.ageHours}h old, not re-pulling`);
        } else {
            console.log(`ℹ️ CFP bracket not stored (${response.status}): ${data && data.message}`);
        }
        return data;
    } catch (err) {
        console.log('ℹ️ CFP bracket refresh failed, scoring from game notes:', err.message);
        return null;
    }
}

// Asks the app whether a regular-season week still has drafted-team games that
// kicked off and aren't final (see modules/admin-status.js pendingRegularWeek).
// Goes through the API like every other step so it works in-process and from a
// standalone job run alike. A failed check degrades to the old behaviour —
// postseason only — and the next run tries again, so it never blocks scoring.
async function fetchPendingRegularWeek(season) {
    try {
        const res = await internalFetch(`${process.env.URL}/scores/pending-regular/${season}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' }
        });
        const data = await res.json();
        if (res.status == 200 && data && data.week != null) return Number(data.week);
    } catch (err) {
        console.log('Could not check for a trailing regular week:', err.message);
    }
    return null;
}

// Which week + phase the pipeline should score right now, from a CFBD calendar.
//
// CFBD's calendar is a list of CONTIGUOUS windows: each entry's lastGameStart is
// the next entry's firstGameStart, and the final entry closes weeks after the
// national championship. So "the current week" is simply the last window that
// has opened. Returns:
//
//   { week, seasonType }  a window covers `now`
//   { skip: reason }      before the first window, or after the last one closed
//
// and THROWS when the calendar is unusable. That last part is the point of this
// function. It replaced a loop that initialized `weekNumber = 1` and could not
// tell "it is week 1" apart from "no window matched" — so an empty calendar (a
// CFBD hiccup, or an empty response served from cache) silently rescored week 1
// mid-season while reporting success, and every offseason run did the same for
// months. Guessing a week is worse than failing: a failed run records a JobRun
// error and emails, a wrong week quietly leaves the real week unscored.
//
// `seasonType` comes from the matched entry rather than being inferred, so the
// postseason is recognized however CFBD numbers its weeks.
function resolveCurrentWeek(calendar, now) {
    if (!Array.isArray(calendar) || !calendar.length) {
        throw new Error('CFBD calendar unavailable or empty — refusing to guess the current week');
    }

    // Sorted by start rather than trusting array order, and entries without a
    // parseable kickoff boundary are dropped — a single garbled row must not be
    // able to shift which week gets scored.
    const windows = calendar
        .map(c => ({
            week: c && c.week,
            seasonType: (c && c.seasonType) === 'postseason' ? 'postseason' : 'regular',
            start: Date.parse((c && c.firstGameStart) || ''),
            end: Date.parse((c && c.lastGameStart) || '')
        }))
        .filter(w => w.week != null && !Number.isNaN(w.start))
        .sort((a, b) => a.start - b.start);

    if (!windows.length) {
        throw new Error('CFBD calendar has no usable week windows — refusing to guess the current week');
    }

    const t = now.getTime();
    const opened = windows.filter(w => w.start <= t);
    if (!opened.length) {
        return { skip: 'preseason — the first week has not started' };
    }

    // In a gap between windows this lands on the week that just ended, which is
    // the one that still needs finalizing.
    const current = opened[opened.length - 1];
    const isFinalWindow = current === windows[windows.length - 1];
    if (isFinalWindow && !Number.isNaN(current.end) && t > current.end) {
        return { skip: 'season over — the last calendar week has closed' };
    }

    return { week: current.week, seasonType: current.seasonType };
}

// Only one full update at a time in this process.
//
// The scheduler and the live poller share the one web dyno, and their rules
// collide by construction: saturday-scores fires at 15:00/18:00/22:00 on the
// minute, and the live poller fires on every :00 mark. So three times every
// Saturday two full updates ran concurrently — two CFBD pulls of the same slate
// (double spend against the monthly budget) and two passes reading, mutating and
// writing back the same weeklyScore arrays.
//
// In-process only. A standalone `node update-daily-scores-job.js` on another host
// isn't covered; the unique index on Game.id is what makes the ingest itself safe
// regardless of who is running it.
let inFlight = null;

function runFullUpdate(opts) {
    if (inFlight) {
        console.log('A full update is already running — skipping this one');
        return Promise.resolve({
            skipped: 'a full update was already running', week: null, seasonType: null,
            teams: 0, gamesNew: 0, gamesUpdated: 0
        });
    }
    inFlight = doFullUpdate(opts || {}).finally(() => { inFlight = null; });
    return inFlight;
}

// The reason a massRetrieveGames result is a failure, or null when it isn't.
// undefined is still treated as a failure with no reason, so a caller or mock
// on the old contract can't make a failed ingest read as a clean one.
function ingestFailure(result) {
    if (!result) return 'no reason given';
    return result.failed || null;
}

// The shared "update everything for the current week" pipeline that the daily /
// Saturday / Sunday jobs all run. Determines the current week from the CFBD
// calendar, ensures rankings exist, pulls games, then updates scores, cumulative
// scores, team scores and records. `withBetting` also refreshes betting lines —
// only the daily job did that historically, so it stays opt-in.
// Returns { week, seasonType } for logging, or { skipped } out of season.
async function doFullUpdate({ withBetting = false } = {}) {

    // Cached per-season (modules/cfbd-calendar.js): the week windows are static
    // intra-day, so frequent polls reuse one fetch instead of spending a CFBD
    // call each time just to compute the current week.
    var calendar = await getCalendar(activeSeason('football'));
    var resolved = resolveCurrentWeek(calendar, new Date());

    if (resolved.skip) {
        console.log(`Nothing to score — ${resolved.skip}`);
        return { skipped: resolved.skip, week: null, seasonType: null, teams: 0, gamesNew: 0, gamesUpdated: 0 };
    }

    var weekNumber = resolved.week;
    var isPostseason = resolved.seasonType === 'postseason';

    console.log("It is currently Week", weekNumber);
    console.log("Is it the postseason yet? ", isPostseason);

    const season = activeSeason('football');
    var seasonType = resolved.seasonType;
    var week = isPostseason ? 1 : weekNumber;

    // Make sure the rankings doc the ENGINE will actually read exists.
    //
    // Regular season only. Postseason games are scored against the LATEST
    // regular-season poll (modules/scoring.js getRankingsForGame) — a doc written
    // months earlier, during the season — so a postseason run has nothing to
    // create. And no postseason rule reads a rank anyway; they all key off notes
    // or home/away.
    //
    // This used to ask for a `postseason` rankings doc. CFBD publishes none until
    // after the title game (`/rankings?year=2026&week=1&seasonType=postseason`
    // returns []), so retrieveRankings threw on data[0].polls and 400'd — every
    // run, all bowl season. With live polling at postseason cadence that is a CFBD
    // call every 30 seconds against the monthly budget, for a document nothing
    // would ever read.
    if (!isPostseason) {
        var rankingsRes = await internalFetch(`${process.env.URL}/rankings/${season}/${weekNumber}/regular`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });
        // Always read the body — an unread response body holds its socket open,
        // and this runs on every poll. It is also what the freshness check needs.
        var storedRanking = await rankingsRes.json().catch(() => null);

        // A doc that exists is not necessarily complete: it is created Monday
        // night, and the Playoff Committee ranking lands in that same week on
        // Tuesday. Re-pull (throttled) until it shows up — see
        // modules/rankings-freshness.js for the Nov 2026 incident.
        if (rankingsRes.status == 200 && !cfpRepullDue(storedRanking, season, weekNumber)) {
            console.log(`Rankings already in system for Season: ${season}, Season Type: regular, Week: ${weekNumber}`);
        } else {
            const created = await internalFetch(`${process.env.URL}/rankings/retrieveRankings`, {
                method: 'POST',
                headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json'
                },
                body: JSON.stringify({ season: String(season), seasonType: 'regular', week: String(weekNumber) }),
            });

            const data = await created.json().catch(() => null);
            if (created.status == 201) {
                console.log("New Rankings", data);
            } else {
                console.log(created.status + " Rankings could not be retrieved");
            }
        }
    }

    var teamCount = 0;
    var gamesNew = 0;
    var gamesUpdated = 0;
    var remainingCalls;
    // Which slate failed to ingest, if any. Scoring still runs on what is already
    // stored; this is what makes the degraded run visible in the job report
    // instead of looking like a clean one.
    var ingestFailed = null;
    // ...and why, as massRetrieveGames reported it (CFBD's status and message,
    // or the HTTP status of our own route). Goes into the JobRun message.
    var ingestError = null;

    // Before any scoring, and NOT gated on isPostseason: the bracket publishes
    // while the calendar still says regular season, and it's worth having from
    // the day it drops rather than from the first bowl game.
    if (bracketWindowOpen(calendar, new Date())) {
        await refreshCfpBracket(season);
    }

    if (isPostseason) {
        // CFBD's postseason window OPENS BEFORE the regular season's last game
        // kicks off: in 2026 the week-15 window closes 2026-12-12T07:59Z while
        // Army–Navy (a week-15 regular-season game) kicks off at 20:00Z that same
        // day. The postseason pull below is `seasonType=postseason`, which never
        // contains that game — so without this the trailing week keeps the 0 it
        // was seeded with and the result is silently lost.
        //
        // Runs FIRST so the shared applyH2HBonuses / updateCumulativeScores /
        // team-score passes below fold in both phases. Costs nothing once the
        // trailing week's games are final: the endpoint answers null and this
        // whole block is skipped.
        var trailingWeek = await fetchPendingRegularWeek(season);
        if (trailingWeek != null) {
            console.log(`Regular week ${trailingWeek} still has games to finalize — pulling it alongside the postseason`);
            var trailing = await retrieveGamesModule.massRetrieveGames(trailingWeek, "regular");
            if (ingestFailure(trailing)) {
                // Flagged like any other failed slate: this pull exists to land a
                // late regular-season result, and a silent miss here loses it.
                ingestFailed = `regular week ${trailingWeek}`;
                ingestError = ingestFailure(trailing);
                console.log(`Regular week ${trailingWeek} ingest failed (${ingestError}) — scoring the games already stored`);
            } else {
                gamesNew += (trailing.newGames || []).length;
                gamesUpdated += (trailing.existingGames || []).length;
            }
            await scoringModule.updateScores("regular", trailingWeek);
        }

        // One CFBD call pulls the whole postseason slate (all CFP rounds).
        var games = await retrieveGamesModule.massRetrieveGames(null, "postseason");
        // massRetrieveGames answers undefined when the ingest call failed (a
        // non-201, including an HTML error page from in front of the API).
        // DEGRADE, never abort: the whole point of the 12-13 Sep 2026 outage was
        // that an exception here skipped updateScores / applyH2HBonuses /
        // updateCumulativeScores / team scores / records entirely, freezing
        // standings for two days. The games already in Mongo are still fully
        // scoreable, so score them and report the ingest failure separately —
        // the same way the trailing-week block above carries on.
        if (ingestFailure(games)) {
            // Appended, not overwritten, when the trailing week failed too.
            ingestFailed = ingestFailed ? `${ingestFailed} + postseason` : 'postseason';
            ingestError = ingestError ? `${ingestError}; ${ingestFailure(games)}` : ingestFailure(games);
            games = undefined;
            console.log(`Postseason game ingest failed (${ingestError}) — scoring the games already stored`);
        } else {
            gamesNew += games.newGames.length;
            gamesUpdated += games.existingGames.length;
            remainingCalls = games.remainingCalls;
        }
        console.log("number of returned new games", gamesNew);
        console.log("number of returned existing games", gamesUpdated);

        // The 12-team CFP spans several postseason weeks, and scoring keys each
        // entry by (season, week) — so score every week present, not just week 1.
        var postWeeks = postseasonWeeksToScore(games);
        for (const pw of postWeeks) {
            await scoringModule.updateScores("postseason", pw);
        }
        week = postWeeks[postWeeks.length - 1];   // report the latest for logging

        // H2H bonuses are regular-season only, but the pass still runs here: a
        // postseason update is often the first job after a late regular week
        // settles, and the pass is a no-op once everything is already applied.
        await scoringModule.applyH2HBonuses();
        await scoringModule.updateCumulativeScores();
        await teamScoringModule.updateAllTeamScores();
        await recordsModule.updateAllTeamRecords();
        if (withBetting) await bettingModule.updateAllBettingLines();
    } else {
        var teams = await retrieveGamesModule.retrieveTeams();
        teamCount = teams.length;
        console.log("number of returned teams", teamCount);

        var games = await retrieveGamesModule.massRetrieveGames(weekNumber, "regular");
        // massRetrieveGames answers undefined when the ingest call failed (a
        // non-201, including an HTML error page from in front of the API).
        // DEGRADE, never abort: the whole point of the 12-13 Sep 2026 outage was
        // that an exception here skipped updateScores / applyH2HBonuses /
        // updateCumulativeScores / team scores / records entirely, freezing
        // standings for two days. The games already in Mongo are still fully
        // scoreable, so score them and report the ingest failure separately —
        // the same way the trailing-week block above carries on.
        if (ingestFailure(games)) {
            ingestFailed = `regular week ${weekNumber}`;
            ingestError = ingestFailure(games);
            console.log(`Week ${weekNumber} game ingest failed (${ingestError}) — scoring the games already stored`);
        } else {
            gamesNew = games.newGames.length;
            gamesUpdated = games.existingGames.length;
            remainingCalls = games.remainingCalls;
        }
        console.log("number of returned new games", gamesNew);
        console.log("number of returned existing games", gamesUpdated);

        await scoringModule.updateScores("regular", weekNumber);
        // Between weekly scoring and cumulative totals: the bonus is folded into
        // the weekly scores that updateCumulativeScores then sums.
        await scoringModule.applyH2HBonuses();
        await scoringModule.updateCumulativeScores();
        await teamScoringModule.updateAllTeamScores();
        await recordsModule.updateAllTeamRecords();
        if (withBetting) await bettingModule.updateAllBettingLines();
    }

    try {
        const { resolveParlays } = require('./parlay-resolve');
        await resolveParlays();
    } catch (err) {
        console.log('Parlay resolution failed (non-fatal):', err.message);
    }

    return { week, seasonType, teams: teamCount, gamesNew, gamesUpdated, remainingCalls, ingestFailed, ingestError };
}

// The heavy post-completion pass, run over batches of newly completed games.
// Each batch is one (week, seasonType) pair and costs 2 CFBD calls, because
// both endpoints are fetched a week at a time and filtered to the game ids —
// which is exactly why batching a cluster of finals into one pass is cheaper
// than handling each tick's finals separately.
//
// Then the league-wide passes: H2H bonuses, cumulative totals, team scores,
// records and parlays. Those are global rather than per-game, so they run once
// per flush no matter how many games are in it.
async function runCompletionWork(season, groups) {
    let remainingCalls = null;
    let games = 0;

    for (const g of groups) {
        games += g.gameIds.length;

        // Team box scores (1 CFBD call per group) so stat-based parlay legs can
        // resolve in the same pass as score-based ones.
        try {
            const bs = await ingestBoxScores(season, g.week, g.seasonType, g.gameIds);
            if (typeof bs.remainingCalls === 'number') remainingCalls = bs.remainingCalls;
        } catch (err) {
            console.log('Box score ingestion failed (non-fatal):', err.message);
        }

        // Player-level box scores for the game detail view (1 CFBD call per
        // group). Fetches the whole week and filters to the batch's game ids.
        try {
            const ps = await ingestPlayerStats(season, g.week, g.seasonType, g.gameIds);
            if (typeof ps.remainingCalls === 'number') remainingCalls = ps.remainingCalls;
        } catch (err) {
            console.log('Player box score ingestion failed (non-fatal):', err.message);
        }
    }

    await scoringModule.applyH2HBonuses();
    await scoringModule.updateCumulativeScores();
    await teamScoringModule.updateAllTeamScores();
    await recordsModule.updateAllTeamRecords();

    try {
        const { resolveParlays } = require('./parlay-resolve');
        await resolveParlays();
    } catch (err) {
        console.log('Parlay resolution failed (non-fatal):', err.message);
    }

    return { games, groups: groups.length, remainingCalls };
}

// Flush the pending completions if the debounce says it is time. Returns what
// happened so callers can report it; `{ flushed: 0 }` is the common case.
async function maybeFlushCompletions(season, { force = false } = {}) {
    const decision = completionFlush.shouldFlush({ force });
    if (!decision.flush) {
        if (completionFlush.pendingCount()) console.log(`Completion flush deferred — ${decision.reason}`);
        return { flushed: 0, pending: completionFlush.pendingCount() };
    }

    console.log(`Completion flush — ${decision.reason}`);
    const groups = completionFlush.takePending();
    const done = await runCompletionWork(season, groups);
    return { flushed: done.games, groups: done.groups, remainingCalls: done.remainingCalls };
}

// Lightweight live-update pipeline: fetch the CFBD /scoreboard (1 call, and a
// free one — CFBD does not bill /scoreboard), write in-progress scores + game
// state to Game docs, then re-score the current week so standings and H2H
// reflect the live state. Skips the full runFullUpdate overhead (calendar
// resolution, rankings, full game pull) since the poller only needs fresh
// scores.
//
// Newly completed games do NOT settle inline. They go into the pending set in
// modules/completion-flush.js and the heavy pass runs once the cluster goes
// quiet, so the poll cadence can be as fast as we like without multiplying the
// expensive work. On ticks where nothing completed we still re-score, so
// in-progress fantasy points feed the live H2H win-probability bar.
async function doLiveUpdate() {
    const season = activeSeason('football');
    const result = await updateFromScoreboard();

    // Game-day push alerts. DELIBERATELY NOT AWAITED.
    //
    // This function is serialized by the liveInFlight guard in runLiveUpdate, so
    // anything awaited here extends the window in which the NEXT 10-second tick
    // is skipped outright — no scoreboard refresh at all. Sending is exactly the
    // kind of work that would do that: one Mongo query per game to resolve
    // recipients, one HTTPS round-trip to Apple/Google per event per device,
    // and for finals a scoring-config + rankings + bracket fetch per manager.
    // A slate of 8 live games can add seconds. That is the lag #423 just cut,
    // so alerts run alongside the tick rather than inside it.
    //
    // Detaching is safe here in a way it usually is not: notifyEvents and
    // notifyFinals each wrap their whole body in try/catch and return a result
    // rather than throwing, so there is no rejection to leak. The .catch() is a
    // belt-and-braces guard against that contract changing. Nothing downstream
    // reads their result, and the events they carry were computed from deltas
    // already written to the DB — so a send that outlives this tick cannot
    // double-fire or observe torn state.
    //
    // Both are no-ops unless VAPID keys are set, checked before any DB work.
    // Recipients are managers who turned alerts on themselves; see the header of
    // modules/push-notify.js for the optional PUSH_RECIPIENT_IDS narrowing.
    const alertFailed = (e) => console.log(`Push: alert dispatch failed: ${e && e.message}`);
    pushNotify.notifyEvents(result.events || {}).catch(alertFailed);
    if (result.newlyCompleted && result.newlyCompleted.length) {
        pushNotify.notifyFinals(result.newlyCompleted).catch(alertFailed);
    }

    // A tick that changed nothing is still a tick: it may be the one where the
    // pending cluster finally goes quiet, so the flush check has to run before
    // any early return, not after the scoring work.
    if (!result.updated) {
        const flush = await maybeFlushCompletions(season);
        return {
            updated: 0,
            newlyCompleted: 0,
            flushed: flush.flushed,
            pendingCompletions: completionFlush.pendingCount(),
            remainingCalls: flush.remainingCalls != null ? flush.remainingCalls : result.remainingCalls
        };
    }

    // Determine what week/seasonType to re-score from the calendar.
    const calendar = await getCalendar(season);
    const resolved = resolveCurrentWeek(calendar, new Date());
    if (resolved.skip) {
        const flush = await maybeFlushCompletions(season);
        return {
            updated: result.updated,
            skipped: resolved.skip,
            flushed: flush.flushed,
            pendingCompletions: completionFlush.pendingCount(),
            remainingCalls: flush.remainingCalls != null ? flush.remainingCalls : result.remainingCalls
        };
    }

    const { week, seasonType } = resolved;
    const isPostseason = seasonType === 'postseason';

    // Queue this tick's finals before scoring, so the quiet timer starts from
    // when the game actually finished rather than from when the pass ends.
    if (result.newlyCompleted.length) {
        completionFlush.addPending(result.newlyCompleted, { week, seasonType });
    }

    if (isPostseason) {
        // Postseason can span multiple weeks; score all that have games.
        const games = await Game.find({ season, seasonType: 'postseason' }, { week: 1 }).lean();
        const weeks = [...new Set(games.map(g => g.week).filter(w => w != null))].sort((a, b) => a - b);
        for (const pw of (weeks.length ? weeks : [1])) {
            await scoringModule.updateScores('postseason', pw);
        }
    } else {
        await scoringModule.updateScores('regular', week);
    }

    const flush = await maybeFlushCompletions(season);

    return {
        updated: result.updated,
        newlyCompleted: result.newlyCompleted.length,
        flushed: flush.flushed,
        pendingCompletions: completionFlush.pendingCount(),
        week, seasonType,
        remainingCalls: flush.remainingCalls != null ? flush.remainingCalls : result.remainingCalls
    };
}

// Drain whatever is still pending, regardless of the quiet timer. The poller's
// games-live gate stops firing once the last game of a slate finals, so the
// cluster that final produced would otherwise sit in memory with no further
// tick to release it. modules/live-poll.js calls this when it sees pending work
// and no live game.
async function drainCompletions() {
    const season = activeSeason('football');
    return maybeFlushCompletions(season, { force: true });
}

let liveInFlight = null;

// `concurrent: true` marks the two skips that did NO work, as opposed to the
// calendar skip inside doLiveUpdate — which still refreshed the scoreboard and
// ran a flush before deciding there was no week to score. The caller needs the
// difference: modules/live-poll.js records a JobRun per tick, and
// routes/standings.js reads the newest SUCCESSFUL one as the standings' "data
// as of" time. Logging a did-nothing tick as a success moved that badge
// forward without refreshing anything behind it.
function runLiveUpdate() {
    if (liveInFlight) {
        console.log('A live update is already running — skipping');
        return Promise.resolve({ skipped: 'a live update was already running', concurrent: true });
    }
    if (inFlight) {
        console.log('A full update is running — skipping live update');
        return Promise.resolve({ skipped: 'a full update is running', concurrent: true });
    }
    liveInFlight = doLiveUpdate().finally(() => { liveInFlight = null; });
    return liveInFlight;
}

module.exports = {
    _cfpRepullAttempts,
    runFullUpdate, runLiveUpdate, postseasonWeeksToScore, resolveCurrentWeek,
    refreshCfpBracket, bracketWindowOpen, resetBracketThrottle,
    drainCompletions, runCompletionWork,
    BRACKET_MAX_AGE_HOURS, BRACKET_LOOKAHEAD_DAYS, BRACKET_TAIL_DAYS,
    _clearInFlight: () => { inFlight = null; liveInFlight = null; }
};
