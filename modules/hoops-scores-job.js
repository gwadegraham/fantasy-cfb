// Scheduled entry point for basketball scoring (#316).
//
// In modules/ rather than a root update-*-job.js file, like the Captain
// reminder and the recap notice: it reads and writes the database directly
// and runs inside the web dyno via modules/scheduler.js. It does NOT go
// through modules/score-job.js — that wraps football's HTTP-driven
// updateScores, and none of this needs HTTP.
//
// Scores EVERY basketball league, which today is however many exist. A
// football league is never touched: the league list comes from the season
// cache's sport, not from a name.
//
// Runs nightly. Basketball plays most nights, and a week is rescored in
// full each time rather than incrementally, so a late final or a corrected
// roster is picked up by the next pass without anyone asking.

// A NAMESPACE import, not a destructure. job-logger writes over HTTP, so a
// test has no server and the row never lands — the only way to assert this
// job records its outcome is to watch the calls, and a destructured
// reference cannot be spied on. The same trap made a seasonForLeague spy
// useless earlier in this branch.
const jobLogger = require('./job-logger');
const jobMailer = require('./job-mailer');
const { guardJob } = require('./job-guard');
const { scoreHoopsWeek } = require('./hoops-scoring-pass');
const { resolveCurrentWeek, seasonStartFrom } = require('./hoops-calendar');
const HoopsGame = require('./../models/hoopsGame');
const League = require('./../models/league');
const seasons = require('./active-season');
const prune = require('./hoops-prune-dropped');
// A namespace, so a test can stand in for the CBBD-backed refresh.
const hoopsGames = require('../routes/hoopsGames');

const JOB_NAME = 'hoops-scores';
const LABEL = 'Hoops Scores';

// RETURN SHAPE, which bit once already: `skippedReason` is a string and
// means the whole run did nothing; `skipped` is always an array of
// per-league notes. They were both called `skipped`, so a caller joining
// the array crashed on the run where it was a sentence.
//
// Every league the season cache says plays basketball, with its own season.
async function basketballLeagues() {
    const docs = await League.find({}, { code: 1, status: 1, _id: 0 }).lean();
    return docs
        .filter(d => d.status !== 'archived')
        .filter(d => seasons.sportForLeague(d.code) === 'basketball')
        .map(d => ({ league: d.code, season: seasons.seasonForLeague(d.code) }))
        .filter(l => Number.isFinite(l.season));
}

// How far back to look for results. Three days covers a Sunday played
// after Saturday night's run, a West Coast tip that finishes after
// midnight Eastern, and a dyno that missed a night.
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

// ...unless a game older than that is still stuck in progress. CBBD
// sometimes finishes a game days late: the Rady Children's Invitational
// consolation and final (27 Nov 2026) were listed against a "TBD" opponent
// and stayed in_progress past the next three nightly runs. When CBBD did
// mark them final, with the real opponents, they were outside the window,
// so no run ever fetched them. They held H2H week 4 open, and the 7-day
// overdue rule would have dropped them unscored.
//
// So the window reaches back to the oldest game still in_progress, up to
// LATE_RESULT_MS. It costs nothing extra: /games is fetched in 30-day
// windows, so 14 days is still one call. The same start picks the weeks to
// rescore, so a late final is banked the night it lands.
//
// in_progress ONLY, not every unfinished row. A game that tipped was
// played, so its result is owed. A row still "scheduled" past its date is
// usually a game that never happened (a stale listing, a bracket slot that
// was not used); the prune and the overdue rule handle those. Widening for
// one would also ask CBBD for regular-season games in late March, when the
// only regular row left in the window may be that stale one: CBBD returns
// none, the refresh 422s, and the job fails every night for two weeks.
const LATE_RESULT_MS = 14 * 24 * 60 * 60 * 1000;
async function lookbackStart(season, now) {
    const base = new Date(now.getTime() - LOOKBACK_MS);
    const oldest = await HoopsGame.findOne({
        season,
        status: 'in_progress',
        startDate: { $gte: new Date(now.getTime() - LATE_RESULT_MS), $lt: base }
    }, { startDate: 1, _id: 0 }).sort({ startDate: 1 }).lean();
    return oldest ? new Date(oldest.startDate) : base;
}

// WHICH WEEKS TO SCORE — from the RESULTS, not from the calendar.
//
// Scoring only "this week" loses every Sunday game, permanently. The
// scheduler runs on Central time, so a 23:30 CT run is 00:30 EASTERN the
// next day, and the hoops calendar buckets weeks Monday-to-Sunday on the
// Eastern day. Sunday's games are stamped week N, are played after
// Saturday night's run, and the Sunday-night run asks for week N+1 —
// which is empty. No later run ever asks for week N again, and scores are
// banked at time of play, so those games are never worth anything.
//
// Measured against the real 2027 schedule: 377 of 5,286 games, 7.1% of the
// season — and because the NCAA ladder pays per round PLAYED, half the
// Round of 32 and half the Elite Eight are Sunday games too.
//
// So: every week that has a game which went final recently. That also
// picks up a late result, a corrected roster and a missed night, and it
// needs no reasoning about timezones at all. Re-scoring a week is free —
// writeWeek replaces the entry rather than appending.
//
// `since` is the refresh's start (lookbackStart), read BEFORE the refresh:
// after it, a late final is final and no longer widens anything.
async function weeksToScore(season, now, since = new Date(now.getTime() - LOOKBACK_MS)) {
    const recent = await HoopsGame.distinct('week', {
        season, status: 'final', startDate: { $gte: since }
    });
    const weeks = recent.filter(w => Number.isFinite(Number(w))).map(Number).sort((a, b) => a - b);
    if (weeks.length) return { weeks };

    // Nothing has finished lately. Fall back to the calendar so a league
    // with no results yet still gets its zero-week written — an absent week
    // and a zero week read the same in a total but not in a weekly table,
    // and H2H settles per week.
    const first = await HoopsGame.findOne({ season }, { startDate: 1, _id: 0 }).sort({ startDate: 1 }).lean();
    if (!first) return { skip: 'no schedule ingested' };
    const last = await HoopsGame.findOne({ season }, { startDate: 1, _id: 0 }).sort({ startDate: -1 }).lean();
    const when = resolveCurrentWeek({
        seasonStart: seasonStartFrom(first.startDate),
        lastGameDate: last && last.startDate,
        now
    });
    if (when.skip || !Number.isFinite(when.week)) return { skip: when.skip || 'no current week' };
    return { weeks: [when.week] };
}

// Which season types the nightly refresh asks CBBD for. Each is a billable
// call, so only what can have results:
//   - regular, when the stored schedule has regular games in the window;
//   - postseason, when it has postseason games there — OR when the regular
//     season has ended within POSTSEASON_DISCOVERY_MS. Tournament matchups
//     are set after the schedule ingest, so those games may not be stored
//     yet, and the refresh is what creates them (it upserts). Without this a
//     bracket game nobody ingested would never land, and never score.
// Nothing scheduled and no season just ended: no call at all — the
// off-season costs nothing.
const POSTSEASON_DISCOVERY_MS = 45 * 24 * 60 * 60 * 1000;
async function seasonTypesToRefresh(season, start, end) {
    const types = [];
    if (await HoopsGame.exists({ season, seasonType: 'regular', startDate: { $gte: start, $lte: end } })) types.push('regular');
    let post = await HoopsGame.exists({ season, seasonType: 'postseason', startDate: { $gte: start, $lte: end } });
    if (!post) {
        const lastRegular = await HoopsGame.findOne({ season, seasonType: 'regular' }, { startDate: 1, _id: 0 }).sort({ startDate: -1 }).lean();
        const t = lastRegular && new Date(lastRegular.startDate).getTime();
        post = !!t && t < end.getTime() && end.getTime() - t <= POSTSEASON_DISCOVERY_MS;
    }
    if (post) types.push('postseason');
    return types;
}

// Wrapped so a failure BEFORE the per-season loop mails too (#574); the
// silent skips below are returns, so they stay silent.
async function run({ now = new Date() } = {}) {
    return guardJob({ jobName: JOB_NAME, label: LABEL, now }, state => runOnce(now, state));
}

async function runOnce(now, state) {
    const startMs = Date.now();
    const leagues = await basketballLeagues();

    // No basketball league is the normal state for most of this app's life.
    // Silent, and no JobRun: a nightly "nothing to do" row on the admin
    // strip is noise, and the Captain reminder already sets that precedent.
    if (!leagues.length) return { skippedReason: 'no basketball leagues', skipped: [], done: [] };

    const done = [];
    const skipped = [];
    // Refresh notes are reported, not counted as work: a night with nothing to
    // score stays a silent skip, as it was before the refresh existed.
    const refreshed = [];
    let failed = null;
    const pruneNotes = [];

    // THE SAFETY NET under the live poller (#505). Pull the last LOOKBACK_MS
    // of results from CBBD before scoring, so a final the poller missed — it
    // is opt-in (LIVE_POLL_ENABLED), a dyno can restart mid-slate, CBBD can
    // correct a score — still lands tonight. Before #505 nothing called this
    // refresh at all, and no basketball game would ever have gone final.
    //
    // At most one billable call per season type that can have results —
    // see seasonTypesToRefresh.
    const starts = new Map();
    for (const season of [...new Set(leagues.map(l => l.season))]) {
        const end = now;
        const start = await lookbackStart(season, now);
        starts.set(season, start);
        const types = await seasonTypesToRefresh(season, start, end);
        for (const seasonType of types) {
            try {
                const out = await hoopsGames.refreshResults({ season, seasonType, start, end });
                if (out.code === 200) {
                    const note = prune.pruneNote(out.body.prune);
                    refreshed.push(`${season} ${seasonType} results: ${out.body.finals} final of ${out.body.games}${note ? `, ${note}` : ''}`);
                    // A deletion is never silent: it forces a JobRun even on
                    // a night with nothing to score, and a refusal mails.
                    if (note) pruneNotes.push(note);
                    if (out.body.prune && out.body.prune.refused) {
                        failed = `${season} ${seasonType} ${out.body.prune.refused}`;
                        skipped.push(failed);
                    }
                } else {
                    failed = `${season} ${seasonType} refresh ${out.code}: ${out.body.message}`;
                    skipped.push(failed);
                }
            } catch (err) {
                failed = `${season} ${seasonType} refresh: ${err.message}`;
                skipped.push(failed);
            }
        }
    }

    for (const { league, season } of leagues) {
        try {
            const which = await weeksToScore(season, now, starts.get(season));
            if (which.skip) {
                skipped.push(`${league}: ${which.skip}`);
                continue;
            }
            for (const week of which.weeks) {
                const out = await scoreHoopsWeek(league, { season, week });
                done.push(`${league} wk${week}: ${out.managers} manager(s), ${out.games} game(s), ranks ${out.source}`);
            }
        } catch (err) {
            // One league's failure must not stop the others — and must not
            // vanish, which is the failure mode this repo keeps meeting.
            failed = String((err && err.message) || err);
            skipped.push(`${league}: FAILED ${failed}`);
        }
    }

    if (!done.length && !failed && !pruneNotes.length) {
        // No `|| 'nothing to score'`: there is at least one league by here,
        // and every iteration pushes to done or skipped, so the list is
        // never empty. A fallback would be an unreachable branch dressed up
        // as a safeguard.
        return { skippedReason: skipped.join('; '), skipped, done };
    }

    const secs = Math.round((Date.now() - startMs) / 1000);
    const summary = [...refreshed, ...done, ...skipped].join(' | ') + ` (${secs}s)`;
    const id = await jobLogger.startRun(JOB_NAME);
    state.id = id;
    await jobLogger.finishRun(id, failed ? 'error' : 'success', summary);
    console.log(`[${JOB_NAME}] ${summary}`);

    // A red JobRun alone is the seam that froze football scoring for two
    // days (#430): nobody reads the admin strip until standings stop moving.
    if (failed) {
        await jobMailer.sendJobEmail({
            label: LABEL, when: now.toLocaleString('en-US', { timeZone: 'America/Chicago' }), ok: false,
            rows: [['Leagues', leagues.map(l => l.league).join(', ')], ['Failed after', `${secs}s`]],
            error: summary
        });
    }
    return { done, skipped, failed, summary };
}

module.exports = { run, JOB_NAME, LABEL, basketballLeagues, weeksToScore, seasonTypesToRefresh, lookbackStart, LOOKBACK_MS, LATE_RESULT_MS, POSTSEASON_DISCOVERY_MS };
