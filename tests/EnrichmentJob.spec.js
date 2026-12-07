// Covers the server-to-server network seam: modules/internal-api.js (the token
// wrapper) and update-enrichment-job.js (a cron entry point). The only external
// dependency is the global fetch, which we stub and route by URL — the same
// pattern the scoring-module tests use — so no server or CFBD call is needed.

// The run report is the mailer's job (tests/JobEmail.spec.js); stub it so this
// suite never builds a real SMTP transport.
jest.mock('../modules/job-mailer', () => ({
    sendJobEmail: jest.fn(() => Promise.resolve()),
    emailOnSuccess: () => false
}));

jest.mock('../modules/cfbd-calendar', () => ({
    getCalendar: jest.fn(() => Promise.reject(new Error('no calendar stub')))
}));
jest.mock('../modules/score-update', () => ({
    resolveCurrentWeek: jest.fn(() => null),
    bracketWindowOpen: jest.fn(() => false)
}));

const { getCalendar } = require('../modules/cfbd-calendar');
const { resolveCurrentWeek, bracketWindowOpen } = require('../modules/score-update');

const { internalFetch } = require('../modules/internal-api');
const { sendJobEmail } = require('../modules/job-mailer');
const enrichmentJob = require('../update-enrichment-job');

const OLD_ENV = process.env;
const OLD_ARGV = process.argv;

beforeEach(() => {
    process.env = { ...OLD_ENV, URL: 'http://test.local', INTERNAL_API_TOKEN: 'secret-token', YEAR: '2025' };
    process.argv = ['node', 'update-enrichment-job.js'];   // no CLI season/flag by default
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { process.env = OLD_ENV; process.argv = OLD_ARGV; jest.restoreAllMocks(); });

describe('internalFetch', () => {
    test('attaches the internal token while preserving the url, method, and other headers', async () => {
        global.fetch = jest.fn(() => Promise.resolve({ status: 200, json: () => Promise.resolve({}) }));
        await internalFetch('http://test.local/teams/2025/enrich', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }
        });
        const [url, opts] = global.fetch.mock.calls[0];
        expect(url).toBe('http://test.local/teams/2025/enrich');
        expect(opts.method).toBe('POST');
        expect(opts.headers['Content-Type']).toBe('application/json');
        expect(opts.headers['X-Internal-Token']).toBe('secret-token');
    });

    test('sends an empty token header when none is configured', async () => {
        delete process.env.INTERNAL_API_TOKEN;
        global.fetch = jest.fn(() => Promise.resolve({ status: 200, json: () => Promise.resolve({}) }));
        await internalFetch('http://test.local/ping');
        expect(global.fetch.mock.calls[0][1].headers['X-Internal-Token']).toBe('');
    });
});

describe('update-enrichment-job run()', () => {
    // Route the job's internal calls to fake responses: the two data POSTs plus
    // the job-run start/finish the logger writes around them.
    function stubFetch(over = {}) {
        global.fetch = jest.fn((url, opts) => {
            const res = { status: 200, __opts: opts };
            if (url.includes('/job-runs')) {
                res.status = opts && opts.method === 'POST' ? 201 : 200;
                res.json = () => Promise.resolve({ _id: 'run-1' });
            } else if (url.includes('/enrich')) {
                res.status = over.enrichStatus || 200;
                res.json = () => Promise.resolve(over.enrichBody || { updated: 130 });
            } else if (url.includes('/schedule') && opts && opts.body && JSON.parse(opts.body).seasonType === 'postseason') {
                res.status = over.postStatus || 201;
                res.json = () => Promise.resolve(over.postBody || { created: 40, updated: 6, total: 46 });
            } else if (url.includes('/schedule')) {
                res.status = over.scheduleStatus || 201;
                res.json = () => Promise.resolve(over.scheduleBody || { created: 12, updated: 700, total: 712 });
            } else if (url.includes('/media')) {
                res.status = over.mediaStatus || 200;
                res.json = () => Promise.resolve({ updated: 55 });
            } else if (url.includes('/pregame-wp')) {
                res.status = over.wpStatus || 200;
                res.json = () => Promise.resolve(over.wpBody || { updated: 42 });
            } else {
                res.json = () => Promise.resolve({});
            }
            return Promise.resolve(res);
        });
    }

    // The data calls only. Job-run bookkeeping is asserted separately, and so is
    // the season lookup — a standalone job has no DB connection, so it asks the
    // server which season is active (modules/remote-season.js).
    const dataCalls = () => global.fetch.mock.calls
        .filter(c => !c[0].includes('/job-runs') && !c[0].includes('/seasons/'));

    test('posts enrich + schedule + media to the season endpoints with the internal token', async () => {
        stubFetch();
        const results = await enrichmentJob.run();

        const calls = dataCalls();
        expect(calls).toHaveLength(4);
        const urls = calls.map(c => c[0]);
        expect(urls).toContain('http://test.local/teams/2025/enrich');
        expect(urls).toContain('http://test.local/games/2025/schedule');
        expect(urls).toContain('http://test.local/games/2025/media');
        expect(urls).toContain('http://test.local/betting/retry-stat-legs');

        // Every internal call carries the token and is a POST.
        calls.forEach(([, opts]) => {
            expect(opts.method).toBe('POST');
            expect(opts.headers['X-Internal-Token']).toBe('secret-token');
        });

        expect(results.teams.body.updated).toBe(130);
        expect(results.media.body.updated).toBe(55);
        expect(results.schedule.body.updated).toBe(700);
    });

    // The reason the schedule leg exists: a game more than a week out is only
    // ever re-dated by this call, so it has to run on EVERY enrichment run —
    // not just in-season ones, and not only when a week resolves. A preseason
    // run is exactly when the first full schedule lands.
    test('refreshes the whole season schedule on every run, preseason included', async () => {
        stubFetch();
        await enrichmentJob.run({ preseason: true });
        const sched = global.fetch.mock.calls.find(c => c[0].includes('/schedule'));
        expect(sched).toBeDefined();
        expect(sched[1].method).toBe('POST');
    });

    // Before media, so the outlet pass writes onto the rows the schedule call
    // just created or re-dated rather than a week behind them.
    test('refreshes the schedule before attaching media', async () => {
        stubFetch();
        await enrichmentJob.run();
        const urls = dataCalls().map(c => c[0]);
        expect(urls.findIndex(u => u.includes('/schedule')))
            .toBeLessThan(urls.findIndex(u => u.includes('/media')));
    });

    // The schedule route answers 201 (it creates games). Treating only 200 as
    // OK would file every single healthy run as a failure.
    test('accepts the schedule route\'s 201 as success', async () => {
        stubFetch();
        await enrichmentJob.run();
        const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
        expect(JSON.parse(finish[1].body).status).toBe('success');
    });

    // A schedule leg that didn't land must not read as a clean run — a silent
    // failure here is indistinguishable from the stale dates it was added to fix.
    test('a failed schedule leg is recorded as an error, not a success', async () => {
        stubFetch({ scheduleStatus: 400, scheduleBody: { message: 'CFBD rate limit' } });
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(enrichmentJob.run()).rejects.toThrow(/schedule -> 400/);

        const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
        const done = JSON.parse(finish[1].body);
        expect(done.status).toBe('error');
        expect(done.message).toContain('CFBD rate limit');
    });

    test('always sends scope "all" to the enrich endpoint', async () => {
        stubFetch();
        await enrichmentJob.run();
        let enrich = global.fetch.mock.calls.find(c => c[0].includes('/enrich'));
        expect(JSON.parse(enrich[1].body).scope).toBe('all');

        global.fetch.mockClear();
        await enrichmentJob.run({ preseason: true });
        enrich = global.fetch.mock.calls.find(c => c[0].includes('/enrich'));
        expect(JSON.parse(enrich[1].body).scope).toBe('all');
    });

    test('fetches pregame WP when calendar resolves a current week', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 3 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 3, skip: false });
        stubFetch();
        const results = await enrichmentJob.run();

        const wpCall = global.fetch.mock.calls.find(c => c[0].includes('/pregame-wp'));
        expect(wpCall).toBeDefined();
        expect(JSON.parse(wpCall[1].body)).toMatchObject({ week: 3 });
        expect(results.pregameWP.body.updated).toBe(42);

        const enrichCall = global.fetch.mock.calls.find(c => c[0].includes('/enrich'));
        expect(JSON.parse(enrichCall[1].body).week).toBe(3);
    });

    test('pregame WP failure is non-fatal — job still succeeds', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 1 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 1, skip: false });
        stubFetch({ wpStatus: 500, wpBody: { message: 'CFBD down' } });
        const results = await enrichmentJob.run();

        expect(results.pregameWP.status).toBe(500);
        expect(results.teams.body.updated).toBe(130);
    });

    test('skips pregame WP on preseason runs even when currentWeek is resolved', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 1 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 1, skip: false });
        stubFetch();
        await enrichmentJob.run({ preseason: true });

        const wpCall = global.fetch.mock.calls.find(c => c[0].includes('/pregame-wp'));
        expect(wpCall).toBeUndefined();
    });

    test('a CLI season argument overrides the YEAR env var', async () => {
        process.argv = ['node', 'update-enrichment-job.js', '2026'];
        stubFetch();
        await enrichmentJob.run();
        expect(dataCalls()[0][0]).toContain('/teams/2026/enrich');
    });

    test('exposes a stable JOB_NAME for the scheduler/logger', () => {
        expect(enrichmentJob.JOB_NAME).toBe('enrichment');
    });

    test('records a job run: start under the job name, then success with a summary', async () => {
        stubFetch();
        await enrichmentJob.run();

        const start = global.fetch.mock.calls.find(c => c[0].endsWith('/job-runs'));
        expect(JSON.parse(start[1].body)).toMatchObject({ jobName: 'enrichment', season: '2025' });

        const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
        expect(finish[1].method).toBe('PATCH');
        const done = JSON.parse(finish[1].body);
        expect(done.status).toBe('success');
        expect(done.message).toContain('130 teams enriched');
        expect(done.message).toContain('712 games rescheduled (12 new)');
    });

    // The whole point of the logging: a leg that didn't land must not be filed
    // as a healthy run, or stale SP+ stays as invisible as it was before.
    test('a non-200 from either leg is recorded as an error, not a success', async () => {
        stubFetch({ enrichStatus: 500, enrichBody: { message: 'CFBD timeout' } });
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(enrichmentJob.run()).rejects.toThrow(/enrich -> 500/);

        const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
        const done = JSON.parse(finish[1].body);
        expect(done.status).toBe('error');
        expect(done.message).toContain('CFBD timeout');

        // Failures always email, regardless of JOB_EMAIL_ON_SUCCESS.
        expect(sendJobEmail).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    });
    // Dec 2026: the CFP bracket showed every first-round game with no date or
    // TV, because postseason games only reached the collection once scoring
    // hit the postseason week, so the media pass had nowhere to write.
    describe('postseason schedule', () => {
        const postCalls = () => global.fetch.mock.calls.filter(c => c[0].includes('/schedule')
            && c[1].body && JSON.parse(c[1].body).seasonType === 'postseason');

        test('inside the bracket window: pulls the postseason games, before media', async () => {
            bracketWindowOpen.mockReturnValueOnce(true);
            stubFetch();
            const results = await enrichmentJob.run();

            expect(postCalls()).toHaveLength(1);
            const urls = dataCalls().map(c => c[0] + (c[1].body || ''));
            expect(urls.findIndex(u => u.includes('postseason')))
                .toBeLessThan(urls.findIndex(u => u.includes('/media')));
            expect(results.postSchedule.body.created).toBe(40);

            const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
            expect(JSON.parse(finish[1].body).message).toContain('46 postseason games scheduled');
        });

        test('outside it: one schedule call, regular season only', async () => {
            stubFetch();
            await enrichmentJob.run();
            expect(postCalls()).toHaveLength(0);
            expect(global.fetch.mock.calls.filter(c => c[0].includes('/schedule'))).toHaveLength(1);
        });

        test('a failed postseason pull does not fail the run', async () => {
            bracketWindowOpen.mockReturnValueOnce(true);
            stubFetch({ postStatus: 400, postBody: { message: 'CFBD hiccup' } });
            const results = await enrichmentJob.run();

            expect(results.postSchedule.status).toBe(400);
            const finish = global.fetch.mock.calls.find(c => c[0].includes('/job-runs/run-1'));
            expect(JSON.parse(finish[1].body).status).toBe('success');
        });
    });
});

// The backfill legs are the ones that broke: they were pointed at `currentWeek`,
// the slate about to be played, so they asked CFBD for box scores of games that
// had not happened and ingested nothing, every week, in silence.
describe('update-enrichment-job box score backfill', () => {
    function stubFetch() {
        global.fetch = jest.fn((url, opts) => {
            const res = { status: 200, __opts: opts };
            if (url.includes('/job-runs')) {
                res.status = opts && opts.method === 'POST' ? 201 : 200;
                res.json = () => Promise.resolve({ _id: 'run-1' });
            } else if (url.includes('/enrich')) {
                res.json = () => Promise.resolve({ updated: 130 });
            } else if (url.includes('/schedule')) {
                res.status = 201;
                res.json = () => Promise.resolve({ created: 12, updated: 700, total: 712 });
            } else if (url.includes('/media')) {
                res.json = () => Promise.resolve({ updated: 55 });
            } else if (url.includes('/player-stats') || url.includes('/team-stats')) {
                res.json = () => Promise.resolve({ ingested: 7 });
            } else {
                res.json = () => Promise.resolve({ updated: 0 });
            }
            return Promise.resolve(res);
        });
    }
    const bodyOf = (fragment) => {
        const call = global.fetch.mock.calls.find(c => c[0].includes(fragment));
        return call ? JSON.parse(call[1].body) : null;
    };

    test('backfills the LAST COMPLETED week, not the upcoming one', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 5 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 5, skip: false });
        stubFetch();
        await enrichmentJob.run();

        // Forward-looking legs stay on the current week...
        expect(bodyOf('/pregame-wp')).toMatchObject({ week: 5 });
        expect(bodyOf('/weather')).toMatchObject({ week: 5 });
        // ...backward-looking ones go to the week whose games are finished.
        expect(bodyOf('/player-stats')).toMatchObject({ week: 4 });
        expect(bodyOf('/team-stats')).toMatchObject({ week: 4 });
    });

    test('skips the backfill in week 1 — there is no completed week yet', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 1 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 1, skip: false });
        stubFetch();
        const results = await enrichmentJob.run();

        expect(bodyOf('/pregame-wp')).toMatchObject({ week: 1 });
        expect(global.fetch.mock.calls.some(c => c[0].includes('/player-stats'))).toBe(false);
        expect(global.fetch.mock.calls.some(c => c[0].includes('/team-stats'))).toBe(false);
        expect(results.teamStats).toBeUndefined();
    });

    test('preseason runs skip both backfill legs', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 4 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 4, skip: false });
        stubFetch();
        await enrichmentJob.run({ preseason: true });

        expect(global.fetch.mock.calls.some(c => c[0].includes('/player-stats'))).toBe(false);
        expect(global.fetch.mock.calls.some(c => c[0].includes('/team-stats'))).toBe(false);
    });

    test('team stat backfill counts land in the run summary', async () => {
        getCalendar.mockResolvedValueOnce([{ week: 3 }]);
        resolveCurrentWeek.mockReturnValueOnce({ week: 3, skip: false });
        stubFetch();
        await enrichmentJob.run();

        const finish = global.fetch.mock.calls.find(
            c => c[0].includes('/job-runs/') && c[1].method === 'PATCH');
        const summary = JSON.parse(finish[1].body).message;
        expect(typeof summary).toBe('string');
        expect(summary).toContain('7 games given team stats');
    });
});
