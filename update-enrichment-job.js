if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config();
}

const { internalFetch } = require('./modules/internal-api');
const { remoteSeason } = require('./modules/remote-season');
const { startRun, finishRun } = require('./modules/job-logger');
const { sendJobEmail, emailOnSuccess } = require('./modules/job-mailer');
const { getCalendar } = require('./modules/cfbd-calendar');
const { resolveCurrentWeek, bracketWindowOpen } = require('./modules/score-update');

// Pulls opponent-agnostic CFBD data onto each team's season, plus the full
// season schedule and broadcast outlets onto games. Every run pulls all 5 team
// endpoints (SP+, FPI, talent, returning production, coaches) = ~5 CFBD calls
// for the enrich leg, plus 1 each for the schedule and media legs. With the
// 5k/mo Tier 1 budget this is cheap enough to run weekly.
//
// The 'preseason' flag now only controls whether pregame WP / weather / box
// score backfill / stat retries are skipped (no games to score yet).
//
// Timing for the weekly run is owned by modules/scheduler.js; running this file
// directly is a manual fallback:
//   node update-enrichment-job.js 2026
//   node update-enrichment-job.js 2026 preseason  (skips WP/weather/stat-retry)
//
// Like the scoring jobs, every run is recorded as a JobRun (start -> success/
// error) and a failure emails the run report.
const JOB_NAME = 'enrichment';

async function run(opts = {}) {
    const startMs = Date.now();
    const when = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
    const season = parseInt(process.argv[2], 10) || await remoteSeason('football');
    if (season == null || !Number.isFinite(Number(season))) {
        console.error(`enrichment: no active season could be resolved — refusing to run rather than ingesting against "${season}"`);
        return { skipped: 'no active season' };
    }
    const preseason = opts.preseason || process.argv[3] === 'preseason';
    const label = `Enrichment${preseason ? ' (preseason)' : ''}`;
    const results = {};

    async function post(path, body) {
        const res = await internalFetch(`${process.env.URL}${path}`, {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined
        });
        const resBody = await res.json().catch(() => ({}));
        if (res.status !== 200) console.log(`${path} -> ${res.status}:`, resBody.message || resBody);
        return { status: res.status, path, body: resBody };
    }

    // Resolve the current CFBD week so SP+ snapshots and pregame WP are tagged.
    let currentWeek = null;
    let calendar = null;
    try {
        calendar = await getCalendar(season);
        const resolved = resolveCurrentWeek(calendar, new Date());
        if (resolved && !resolved.skip) currentWeek = resolved.week;
    } catch (e) {
        console.log(`[${JOB_NAME}] could not resolve current week: ${e.message}`);
    }

    const id = await startRun(JOB_NAME, { season: String(season) });
    try {
        const enrichBody = { scope: 'all' };
        if (currentWeek != null) enrichBody.week = currentWeek;
        results.teams = await post(`/teams/${season}/enrich`, enrichBody);

        // The whole regular-season schedule, 1 CFBD call, BEFORE media so the
        // outlet pass lands on freshly-dated rows (and on any game the August
        // pull didn't have at all — 2026 was missing week 14 entirely).
        //
        // This is the only refresh a future week gets. The scoring jobs
        // mass-create the CURRENT week only, and CFBD doesn't firm up a kickoff
        // until ~12 days out, so without this every game more than a week away
        // keeps its preseason placeholder date and advertises the wrong day.
        results.schedule = await post(`/games/${season}/schedule`);

        // The bowl and CFP games too, from two weeks before the postseason
        // through its last game (1 CFBD call). Without it they only enter the
        // games collection when the scoring jobs reach the postseason week, so
        // the media pass below had no row to put a broadcast on, and the CFP
        // bracket showed every first-round game with no date or TV (Dec 2026).
        if (bracketWindowOpen(calendar, new Date())) {
            results.postSchedule = await post(`/games/${season}/schedule`, { seasonType: 'postseason' });
        }

        results.media = await post(`/games/${season}/media`);

        // Pregame win probabilities and weather look FORWARD, at the week about
        // to be played.
        //
        // Box scores look BACKWARD. They only exist for games that have already
        // finished, so asking for `currentWeek` — the upcoming slate — fetched a
        // week with no results in it and ingested nothing, every single week.
        // The last completed week is the one with games to backfill; this runs
        // Tuesday morning, by which point week N-1 is finished down to its
        // Monday-night game.
        const backfillWeek = currentWeek != null && currentWeek > 1 ? currentWeek - 1 : null;
        if (!preseason && currentWeek != null) {
            results.pregameWP = await post(`/games/${season}/pregame-wp`, { week: currentWeek });
            results.weather = await post(`/games/${season}/weather`, { week: currentWeek });
        }
        if (!preseason && backfillWeek != null) {
            results.playerStats = await post(`/games/${season}/player-stats`, { week: backfillWeek });
            results.teamStats = await post(`/games/${season}/team-stats`, { week: backfillWeek });
        }

        // Retry stat-based parlay legs whose box scores weren't available on
        // first resolution (1 CFBD call max, non-fatal).
        if (!preseason) {
            try {
                results.statRetry = await post('/betting/retry-stat-legs', { season });
            } catch (e) {
                console.log(`[${JOB_NAME}] stat-leg retry warning:`, e.message);
            }
        }

        // A non-OK status from a core leg means the data did NOT land. The
        // schedule route answers 201 (it creates games), the others 200.
        const OK = { 200: true, 201: true };
        const coreLeg = [results.teams, results.schedule, results.media].filter(r => !OK[r.status]);
        if (coreLeg.length) {
            throw new Error(coreLeg.map(r => `${r.path} -> ${r.status}`
                + (r.body && r.body.message ? ` (${r.body.message})` : '')).join('; '));
        }
        // The postseason schedule is a nice-to-have: scoring pulls those games
        // itself on game day, so a miss here is a missing date/TV line, not
        // missing points.
        if (results.postSchedule && !OK[results.postSchedule.status]) {
            console.log(`[${JOB_NAME}] postseason schedule warning:`, results.postSchedule.body.message || results.postSchedule.status);
        }
        // Pregame WP / weather failures are non-fatal — log but don't fail.
        if (results.pregameWP && results.pregameWP.status !== 200) {
            console.log(`[${JOB_NAME}] pregame WP warning:`, results.pregameWP.body.message || results.pregameWP.status);
        }
        if (results.weather && results.weather.status !== 200) {
            console.log(`[${JOB_NAME}] weather warning:`, results.weather.body.message || results.weather.status);
        }

        const schedUpdated = results.schedule ? (results.schedule.body.updated || 0) : 0;
        const schedCreated = results.schedule ? (results.schedule.body.created || 0) : 0;
        const postCount = results.postSchedule && OK[results.postSchedule.status]
            ? (results.postSchedule.body.created || 0) + (results.postSchedule.body.updated || 0) : 0;
        const wpUpdated = results.pregameWP ? (results.pregameWP.body.updated || 0) : 0;
        const wxUpdated = results.weather ? (results.weather.body.updated || 0) : 0;
        const psIngested = results.playerStats ? (results.playerStats.body.ingested || 0) : 0;
        const tsIngested = results.teamStats ? (results.teamStats.body.ingested || 0) : 0;
        const statRetried = results.statRetry ? (results.statRetry.body.retried || 0) : 0;
        const statResolved = results.statRetry ? (results.statRetry.body.resolved || 0) : 0;
        const secs = Math.round((Date.now() - startMs) / 1000);
        const summary = `${results.teams.body.updated} teams enriched · `
            + `${schedUpdated + schedCreated} games rescheduled (${schedCreated} new) · `
            + (postCount ? `${postCount} postseason games scheduled · ` : '')
            + `${results.media.body.updated} games given media`
            + (wpUpdated ? ` · ${wpUpdated} games given pregame WP` : '')
            + (wxUpdated ? ` · ${wxUpdated} games given weather` : '')
            + (psIngested ? ` · ${psIngested} games given player stats` : '')
            + (tsIngested ? ` · ${tsIngested} games given team stats` : '')
            + (statRetried ? ` · ${statRetried} box score retries → ${statResolved} parlays resolved` : '')
            + ` (${secs}s)`;
        console.log(`[${JOB_NAME}] season ${season} (scope=all):`,
            `teams enriched=${results.teams.body.updated}`,
            `schedule updated=${schedUpdated} created=${schedCreated}`,
            `media updated=${results.media.body.updated}`,
            wpUpdated ? `pregameWP updated=${wpUpdated}` : '',
            wxUpdated ? `weather updated=${wxUpdated}` : '',
            psIngested ? `playerStats ingested=${psIngested}` : '',
            tsIngested ? `teamStats ingested=${tsIngested}` : '',
            statRetried ? `statRetry=${statRetried} resolved=${statResolved}` : '');
        await finishRun(id, 'success', summary);

        if (emailOnSuccess()) {
            await sendJobEmail({
                label, when, ok: true,
                rows: [
                    ['Season', String(season)],
                    ['Scope', 'all'],
                    ['Week', currentWeek != null ? String(currentWeek) : 'n/a'],
                    ['Backfilled week', backfillWeek != null ? String(backfillWeek) : 'n/a'],
                    ['Teams enriched', String(results.teams.body.updated)],
                    ['Schedule refreshed', `${schedUpdated} updated, ${schedCreated} new`],
                    ['Games w/ media', String(results.media.body.updated)],
                    ['Pregame WP', String(wpUpdated)],
                    ['Weather', String(wxUpdated)],
                    ['Player stats', String(psIngested)],
                    ['Team stats', String(tsIngested)],
                    ['Stat leg retries', statRetried ? `${statRetried} box scores → ${statResolved} parlays` : '0'],
                    ['Duration', `${secs}s`]
                ]
            });
        }
        return results;
    } catch (err) {
        const secs = Math.round((Date.now() - startMs) / 1000);
        const msg = (err && err.message) ? err.message : String(err);
        console.error(`❌ ${label} failed:`, err);
        await finishRun(id, 'error', msg);
        await sendJobEmail({
            label, when, ok: false,
            rows: [['Season', String(season)], ['Scope', 'all'], ['Failed after', `${secs}s`]],
            error: (err && err.stack) ? err.stack : msg
        });
        throw err;
    }
}

module.exports = { run, JOB_NAME };
if (require.main === module) { run(); }
