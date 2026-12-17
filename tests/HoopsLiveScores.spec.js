// Basketball results refreshing on their own (#505): the scoreboard writer,
// the live poller around it, and the nightly refresh under both.
//
// Before #505 nothing called POST /hoops/games/refresh, so in production no
// basketball game would ever have gone final. Every CBBD call here is stubbed.

// The poller dispatches push alerts (#557). Stubbed: the real VAPID keys are
// in .env, and these tests are about the poller, not who hears what
// (tests/HoopsPushAlerts.spec.js). web-push is mocked as well, belt and braces.
jest.mock('web-push', () => ({ setVapidDetails: jest.fn(), sendNotification: jest.fn() }));
jest.mock('../modules/push-notify', () => ({
    notifyHoopsEvents: jest.fn(),
    notifyHoopsFinals: jest.fn()
}));

const pushNotify = require('../modules/push-notify');
const { useMongo } = require('./helpers/mongo');
const scoreboard = require('../modules/hoops-scoreboard');
const espnBoard = require('../modules/hoops-espn-scoreboard');
const livePoll = require('../modules/hoops-live-poll');
const boxScore = require('../modules/hoops-box-score');
const shotCharts = require('../modules/hoops-shots');
const scoringPass = require('../modules/hoops-scoring-pass');
const scoresJob = require('../modules/hoops-scores-job');
const hoopsGames = require('../routes/hoopsGames');
const cbbd = require('../modules/cbbd-client');
const jobLogger = require('../modules/job-logger');
const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const League = require('../models/league');
const SportSeason = require('../models/sportSeason');
const seasons = require('../modules/active-season');

useMongo();

const LEAGUE = 'hoops-league';
const SEASON = 2027;
const TIP = new Date(Date.UTC(2026, 10, 18, 0, 0));            // 7 PM Eastern
const DURING = new Date(TIP.getTime() + 60 * 60 * 1000);

const game = (id, o = {}) => Object.assign({
    id, season: SEASON, week: 3, seasonType: 'regular', status: 'scheduled',
    startDate: TIP, startTimeTbd: false, homeTeamId: 1, homeTeam: 'Duke', awayTeamId: 2, awayTeam: 'Texas'
}, o);

// A CBBD ScoreboardGame (shape from its published spec).
const row = (id, status, home, away, o = {}) => Object.assign({
    id, status, period: 2, clock: '8:43',
    homeTeam: { id: 1, points: home, lineScores: home == null ? null : [30, home - 30] },
    awayTeam: { id: 2, points: away, lineScores: away == null ? null : [28, away - 28] }
}, o);

let logged;
beforeEach(async () => {
    livePoll._flush._reset();
    livePoll._resetErrors();
    await League.create({ code: LEAGUE, name: 'Hardwood Heroes', sport: 'basketball' });
    await SportSeason.create([{ sport: 'football', season: 2026, status: 'in-season' }, { sport: 'basketball', season: SEASON, status: 'in-season' }]);
    await seasons.prime();
    logged = [];
    jest.spyOn(jobLogger, 'startRun').mockResolvedValue('run-1');
    jest.spyOn(jobLogger, 'finishRun').mockImplementation(async (id, status, msg) => logged.push({ status, msg }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    pushNotify.notifyHoopsEvents.mockReset().mockResolvedValue({ sent: 0 });
    pushNotify.notifyHoopsFinals.mockReset().mockResolvedValue({ sent: 0 });
    // Shot charts have their own tests (HoopsShots.spec.js); here they must
    // never reach CBBD or the roster lookup.
    jest.spyOn(shotCharts, 'ingestShots').mockResolvedValue({ games: 1, stored: 1 });
    // ESPN's overlay has its own tests (HoopsEspnScoreboard.spec.js and the
    // block below); by default it has nothing to say and never hits the network.
    jest.spyOn(espnBoard, 'fetchDay').mockResolvedValue(new Map());
});
afterEach(() => { seasons._reset(); jest.restoreAllMocks(); delete process.env.LIVE_POLL_ENABLED; });

describe('updateFor (one scoreboard row)', () => {
    test('a scheduled game\'s 0-0 is NOT stored as a score', () => {
        expect(scoreboard.updateFor(row(1, 'scheduled', 0, 0), { status: 'postponed' })).toEqual({ status: 'scheduled' });
        expect(scoreboard.updateFor(row(1, 'scheduled', 0, 0), { status: 'scheduled' })).toBeNull();     // nothing changed
    });

    test('only what CHANGED is written', () => {
        const stored = { status: 'in_progress', homePoints: 55, awayPoints: 50, homePeriodPoints: [30, 25], awayPeriodPoints: [28, 22], period: 2, clock: '8:43' };
        expect(scoreboard.updateFor(row(1, 'in_progress', 55, 50), stored)).toBeNull();
        expect(scoreboard.updateFor(row(1, 'in_progress', 55, 50, { clock: '8:10' }), stored)).toEqual({ clock: '8:10' });
    });

    test('in progress: running points, half scores, half and clock', () => {
        expect(scoreboard.updateFor(row(1, 'in_progress', 55, 50), { status: 'scheduled' })).toEqual({
            status: 'in_progress', homePoints: 55, awayPoints: 50,
            homePeriodPoints: [30, 25], awayPeriodPoints: [28, 22], period: 2, clock: '8:43'
        });
    });

    test('final: winners set; a tie (impossible, so a bad row) sets none', () => {
        expect(scoreboard.updateFor(row(1, 'final', 75, 60), {})).toMatchObject({ status: 'final', homeWinner: true, awayWinner: false });
        expect(scoreboard.updateFor(row(1, 'final', 70, 70), {}).homeWinner).toBeUndefined();
    });

    test('a stored final is never walked back by a lagging scoreboard', () => {
        expect(scoreboard.updateFor(row(1, 'in_progress', 70, 60), { status: 'final' })).toBeNull();
    });

    test('a row with no id or status is ignored', () => {
        expect(scoreboard.updateFor({ status: 'final' })).toBeNull();
        expect(scoreboard.updateFor({ id: 1 })).toBeNull();
    });
});

describe('applyScoreboard', () => {
    test('writes our games, ignores others, and reports a final only on the transition', async () => {
        await HoopsGame.create([game(10), game(11)]);
        const first = await scoreboard.applyScoreboard([row(10, 'final', 75, 60), row(11, 'in_progress', 40, 41), row(999, 'final', 1, 0)]);
        expect(first).toMatchObject({ rows: 3, matched: 2, mismatched: 0, updated: 2 });
        expect(first.newlyFinal).toEqual([{ id: 10, week: 3, season: SEASON, seasonType: 'regular' }]);
        const stored = await HoopsGame.findOne({ id: 10 }).lean();
        expect(stored).toMatchObject({ status: 'final', homePoints: 75, awayPoints: 60, homeWinner: true });
        expect((await HoopsGame.findOne({ id: 11 }).lean())).toMatchObject({ status: 'in_progress', period: 2, clock: '8:43' });
        // The same final again is not new.
        const again = await scoreboard.applyScoreboard([row(10, 'final', 75, 60)]);
        expect(again.newlyFinal).toEqual([]);
    });

    // The id is assumed to be /games' id; the TEAMS are what make it this
    // game. A partial id collision must not finalise somebody else's game.
    test('a row whose teams disagree with the stored game is never written', async () => {
        await HoopsGame.create(game(10));
        const out = await scoreboard.applyScoreboard([row(10, 'final', 75, 60, { homeTeam: { id: 99, points: 75 }, awayTeam: { id: 98, points: 60 } })]);
        expect(out).toMatchObject({ matched: 0, mismatched: 1, swapped: 0, updated: 0, newlyFinal: [] });
        expect((await HoopsGame.findOne({ id: 10 }).lean()).status).toBe('scheduled');
    });

    // The scoreboard only ever lists the days around now, so a skipped row
    // can't be fetched again later: the mismatch has to say what disagreed.
    test('a mismatch names the game and both team pairs', async () => {
        await HoopsGame.create(game(10));
        const out = await scoreboard.applyScoreboard([row(10, 'in_progress', 40, 41, {
            homeTeam: { id: 99, location: 'Kansas', points: 40 }, awayTeam: { id: 2, location: 'Texas', points: 41 }
        })]);
        expect(out.mismatches).toEqual([{ id: 10, scoreboard: 'Texas (2) @ Kansas (99)', stored: 'Texas (2) @ Duke (1)' }]);
        // A row with no team ids at all still produces a readable label.
        const bare = await scoreboard.applyScoreboard([row(10, 'in_progress', 40, 41, { homeTeam: null, awayTeam: null })]);
        expect(bare.mismatches[0].scoreboard).toBe('? (?) @ ? (?)');
    });

    // Same two teams on the same id, home and away the other way round: the
    // same game. Each side's points go to its own team, not to whichever
    // side the scoreboard listed them on.
    test('a row with home and away swapped is this game, written the stored way round', async () => {
        await HoopsGame.create(game(10));                                   // Texas (2) @ Duke (1)
        const out = await scoreboard.applyScoreboard([row(10, 'final', 60, 75, {
            homeTeam: { id: 2, points: 60, lineScores: [28, 32] },          // Texas listed at home
            awayTeam: { id: 1, points: 75, lineScores: [30, 45] }
        })]);
        expect(out).toMatchObject({ matched: 1, mismatched: 0, mismatches: [], swapped: 1, updated: 1, fromEspn: 0 });
        expect(out.newlyFinal).toEqual([{ id: 10, week: 3, season: SEASON, seasonType: 'regular' }]);
        expect(await HoopsGame.findOne({ id: 10 }).lean()).toMatchObject({
            status: 'final', homePoints: 75, awayPoints: 60, homePeriodPoints: [30, 45], awayPeriodPoints: [28, 32],
            homeWinner: true, awayWinner: false
        });
    });

    // Number(null) is 0, so two missing ids would "agree". A swap needs all
    // four ids present: one known team is not enough to say which side is which.
    test('a missing team id never makes a swap', async () => {
        await HoopsGame.create(game(10, { awayTeamId: null }));             // stored: ? @ Duke (1)
        const out = await scoreboard.applyScoreboard([row(10, 'final', 60, 75, {
            homeTeam: { id: null, points: 60 }, awayTeam: { id: 1, points: 75 }
        })]);
        expect(out).toMatchObject({ swapped: 0, mismatched: 1, updated: 0 });
        expect((await HoopsGame.findOne({ id: 10 }).lean()).status).toBe('scheduled');
    });

    test('nothing to apply', async () => {
        expect(await scoreboard.applyScoreboard([])).toEqual({ rows: 0, matched: 0, mismatched: 0, mismatches: [], swapped: 0, updated: 0, fromEspn: 0, newlyFinal: [], events: {} });
        expect(await scoreboard.applyScoreboard(null)).toMatchObject({ rows: 0 });
    });
});

describe('the live poller', () => {
    const stubBoard = (rows) => jest.spyOn(cbbd, 'cbbdGet').mockImplementation(async (path) => {
        if (path !== '/scoreboard') throw new Error('unexpected billable call ' + path);
        return { data: rows };
    });

    test('off when LIVE_POLL_ENABLED=false; silent with no basketball league', async () => {
        process.env.LIVE_POLL_ENABLED = 'false';
        expect(await livePoll.run({ now: DURING })).toEqual({ skipped: 'disabled' });
        delete process.env.LIVE_POLL_ENABLED;
        await League.deleteMany({});
        await seasons.prime();
        expect(await livePoll.run({ now: DURING })).toEqual({ skipped: 'no basketball leagues' });
    });

    test('no active basketball season: skipped, not "no games"', async () => {
        jest.spyOn(seasons, 'activeSeason').mockReturnValue(null);
        expect(await livePoll.run({ now: DURING })).toEqual({ skipped: 'no active basketball season' });
    });

    test('no game in progress: no CBBD call and no JobRun', async () => {
        await HoopsGame.create(game(10, { startDate: new Date(DURING.getTime() + 3600e3) }));        // not tipped yet
        const get = stubBoard([]);
        expect(await livePoll.run({ now: DURING })).toEqual({ skipped: 'no game in progress' });
        expect(get).not.toHaveBeenCalled();
        expect(logged).toEqual([]);
    });

    test('a TBD tip is never "in progress"', async () => {
        await HoopsGame.create(game(10, { startTimeTbd: true }));
        const get = stubBoard([]);
        expect((await livePoll.run({ now: DURING })).skipped).toBe('no game in progress');
        expect(get).not.toHaveBeenCalled();
    });

    test('a game on: the free scoreboard updates it, a final queues, and the batch waits for quiet', async () => {
        await HoopsGame.create([game(10), game(11)]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 40, 41)]);
        const box = jest.spyOn(boxScore, 'ingestRecent');
        const out = await livePoll.run({ now: DURING });
        expect(out.summary).toBe('2 of 2 scoreboard games matched, 2 updated, 1 final, 1 pending');
        expect(box).not.toHaveBeenCalled();                                  // held for the quiet window
        expect(logged).toEqual([{ status: 'success', msg: out.summary }]);
    });

    test('once quiet, the batch runs: box scores, then every league rescored for the week', async () => {
        await HoopsGame.create([game(10), game(11)]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 40, 41)]);
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 1, stored: 1 });
        const score = jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 1 });
        await livePoll.run({ now: DURING });
        const later = new Date(DURING.getTime() + 3 * 60 * 1000);           // past the 2-minute quiet window
        const out = await livePoll.run({ now: later });
        expect(score).toHaveBeenCalledWith(LEAGUE, { season: SEASON, week: 3 });
        expect(out.summary).toContain('settled · boxes 1/1 | shots 1/1 | hoops-league wk3: 1 game(s)');
    });

    test('a shot-chart failure is noted, and costs neither the boxes nor the scoring', async () => {
        await HoopsGame.create([game(10), game(11)]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 40, 41)]);
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 1, stored: 1 });
        shotCharts.ingestShots.mockRejectedValue(new Error('Could not reach CBBD'));
        const score = jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 1 });
        await livePoll.run({ now: DURING });
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 3 * 60 * 1000) });
        expect(score).toHaveBeenCalled();
        expect(out.summary).toContain('boxes 1/1 | shots FAILED Could not reach CBBD | hoops-league wk3');
    });

    test('shots: a skip and a partly failed batch both say so', async () => {
        await HoopsGame.create([game(10), game(11)]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 40, 41)]);
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 1, stored: 1 });
        shotCharts.ingestShots.mockResolvedValue({ games: 2, stored: 1, failed: 1, error: 'CBBD 500' });
        jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 1 });
        await livePoll.run({ now: DURING });
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 3 * 60 * 1000) });
        expect(out.summary).toContain('shots 1/2 | shots: 1 failed (CBBD 500)');

        shotCharts.ingestShots.mockResolvedValue({ games: 0, stored: 0, skippedReason: 'no drafted team played' });
        expect(livePoll._flush.pendingCount()).toBe(0);
    });

    test('the slate ends with finals still queued: it drains', async () => {
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'final', 75, 60)]);
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 1, stored: 1 });
        jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 1 });
        await livePoll.run({ now: DURING });                                   // queues the final; nothing live now
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 10e3) });
        expect(out.drained).toBe(true);
        expect(out.summary).toMatch(/^Slate over — settled 1 game\(s\)/);
        expect(livePoll._flush.pendingCount()).toBe(0);
    });

    test('a scoreboard matching NONE of our games is an error, not a quiet night', async () => {
        await HoopsGame.create(game(10, { status: 'in_progress' }));
        stubBoard([row(555, 'in_progress', 10, 8)]);
        const out = await livePoll.run({ now: DURING });
        expect(out.failed).toBe('no scoreboard game matched a stored game');
        expect(logged[0].status).toBe('error');
    });

    // The real case: a busy night where the SAME scoreboard comes back on
    // consecutive ticks. (An empty scoreboard proved nothing — the first
    // version of this test used one, and a JobRun-per-tick bug passed it.)
    test('a tick over an unchanged scoreboard writes nothing and records no JobRun', async () => {
        await HoopsGame.create(game(10));
        const write = jest.spyOn(HoopsGame, 'bulkWrite');
        stubBoard([row(10, 'in_progress', 40, 41)]);
        await livePoll.run({ now: DURING });
        expect(write).toHaveBeenCalledTimes(1);                               // the first tick wrote the score
        write.mockClear();
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 30e3) });
        expect(out.summary).toBe('1 of 1 scoreboard games matched, 0 updated');
        expect(write).not.toHaveBeenCalled();
        expect(logged).toEqual([]);                                           // neither tick is a JobRun
    });

    test('a final whose score an earlier poll already stored is still a NEW final', async () => {
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'in_progress', 75, 60)]);
        await livePoll.run({ now: DURING });
        cbbd.cbbdGet.mockResolvedValue({ data: [row(10, 'final', 75, 60)] });
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 30e3) });
        expect(out.summary).toContain('1 final');
    });

    test('a postseason final is queued as postseason', async () => {
        await HoopsGame.create(game(10, { seasonType: 'postseason' }));
        stubBoard([row(10, 'final', 75, 60)]);
        const add = jest.spyOn(livePoll._flush, 'addPending');
        await livePoll.run({ now: DURING });
        expect(add).toHaveBeenCalledWith([10], { week: 3, seasonType: 'postseason' }, DURING.getTime());
    });

    test('one tick at a time: a tick that starts under a running one is skipped', async () => {
        await HoopsGame.create(game(10));
        let release;
        const get = jest.spyOn(cbbd, 'cbbdGet').mockImplementationOnce(() => new Promise(r => { release = () => r({ data: [] }); }));
        get.mockResolvedValue({ data: [] });                                  // later ticks answer at once
        const first = livePoll.run({ now: DURING });
        // Wait until the first tick is actually inside its scoreboard call.
        for (let i = 0; i < 200 && !release; i++) await new Promise(r => setTimeout(r, 10));
        expect(await livePoll.run({ now: DURING })).toEqual({ skipped: 'previous tick still running' });
        release();
        await first;
        expect((await livePoll.run({ now: new Date(DURING.getTime() + 60e3) })).skipped).not.toBe('previous tick still running');
    });

    test('a team mismatch is an error even when other rows matched', async () => {
        await HoopsGame.create([game(10), game(11)]);
        stubBoard([row(10, 'in_progress', 40, 41), row(11, 'in_progress', 30, 20, { homeTeam: { id: 77, points: 30 } })]);
        const out = await livePoll.run({ now: DURING });
        expect(out.failed).toBe('1 scoreboard game(s) matched an id but not its teams: 11');
        expect(logged[0].status).toBe('error');
        expect(logged[0].msg).toContain('1 team mismatch(es) skipped (game 11: scoreboard ? (2) @ ? (77), stored Texas (2) @ Duke (1))');
    });

    test('past three mismatched games, the message counts the rest', async () => {
        await HoopsGame.create([10, 11, 12, 13, 14].map(id => game(id)));
        const odd = (id) => row(id, 'in_progress', 30, 20, { homeTeam: { id: 77, points: 30 } });
        const fine = row(14, 'in_progress', 40, 41);                       // so it isn't "none matched"
        stubBoard([fine, ...[13, 10, 11, 12].map(odd)]);
        const out = await livePoll.run({ now: DURING });
        expect(out.failed).toBe('4 scoreboard game(s) matched an id but not its teams: 10, 11, 12, 13');
        expect(logged[0].msg).toContain('game 11: scoreboard ? (2) @ ? (77), stored Texas (2) @ Duke (1); +1 more)');
        expect(logged[0].msg).not.toContain('game 12');
    });

    // The error key holds the games' ids: the same count on a different game
    // is a new error, recorded at once; the same games in another row order
    // are the same error, held for 15 minutes.
    test('a different mismatched game is a new error; a reordered scoreboard is not', async () => {
        await HoopsGame.create([10, 11, 12, 14].map(id => game(id)));
        const odd = (id) => row(id, 'in_progress', 30, 20, { homeTeam: { id: 77, points: 30 } });
        const fine = row(14, 'in_progress', 40, 41);
        const at = (s) => new Date(DURING.getTime() + s * 1000);
        stubBoard([fine, odd(10)]);
        await livePoll.run({ now: at(0) });
        stubBoard([fine, odd(11)]);
        await livePoll.run({ now: at(10) });
        expect(logged.map(l => l.msg)).toEqual([expect.stringContaining('game 10:'), expect.stringContaining('game 11:')]);
        stubBoard([fine, odd(11), odd(12)]);
        await livePoll.run({ now: at(20) });
        stubBoard([fine, odd(12), odd(11)]);
        await livePoll.run({ now: at(30) });
        expect(logged).toHaveLength(3);
    });

    test('a swapped row is no error, and the run says it was swapped', async () => {
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'final', 60, 75, { homeTeam: { id: 2, points: 60 }, awayTeam: { id: 1, points: 75 } })]);
        const out = await livePoll.run({ now: DURING });
        expect(out.failed).toBeNull();
        expect(out.summary).toBe('1 of 1 scoreboard games matched, 1 updated, 1 final, 1 pending, 1 with home/away swapped');
        expect(logged).toEqual([{ status: 'success', msg: out.summary }]);
    });

    test('the same error is recorded once per 15 minutes, not every tick', async () => {
        await HoopsGame.create(game(10));
        jest.spyOn(cbbd, 'cbbdGet').mockRejectedValue(new Error('Could not reach CBBD'));
        await livePoll.run({ now: DURING });
        await livePoll.run({ now: new Date(DURING.getTime() + 30e3) });
        await livePoll.run({ now: new Date(DURING.getTime() + 60e3) });
        expect(logged).toHaveLength(1);
        await livePoll.run({ now: new Date(DURING.getTime() + livePoll.ERROR_EVERY_MS + 1) });
        expect(logged).toHaveLength(2);
    });

    test('a scoreboard outage is recorded', async () => {
        await HoopsGame.create(game(10));
        jest.spyOn(cbbd, 'cbbdGet').mockRejectedValue(new Error('Could not reach CBBD'));
        expect(await livePoll.run({ now: DURING })).toEqual({ error: 'Could not reach CBBD' });
        expect(logged[0]).toEqual({ status: 'error', msg: 'scoreboard: Could not reach CBBD' });
    });
});

describe('push alerts from the poller (#557)', () => {
    const stubBoard = (rows) => jest.spyOn(cbbd, 'cbbdGet').mockResolvedValue({ data: rows });
    const flushMicrotasks = () => new Promise(r => setImmediate(r));

    test('a tick hands its events and its new finals to the notifier', async () => {
        await HoopsGame.create([game(10), game(11, { status: 'in_progress', homePoints: 60, awayPoints: 50, period: 2, clock: '5:00' })]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 62, 60, { clock: '3:30' })]);
        await livePoll.run({ now: DURING });
        expect(pushNotify.notifyHoopsEvents).toHaveBeenCalledWith({ 11: [expect.objectContaining({ type: 'closeGame' })] });
        expect(pushNotify.notifyHoopsFinals).toHaveBeenCalledWith([10]);
    });

    test('a quiet tick sends nothing', async () => {
        await HoopsGame.create(game(11, { status: 'in_progress', homePoints: 40, awayPoints: 41, period: 2, clock: '8:43',
            homePeriodPoints: [30, 10], awayPeriodPoints: [28, 13] }));
        stubBoard([row(11, 'in_progress', 40, 41)]);
        await livePoll.run({ now: DURING });
        expect(pushNotify.notifyHoopsEvents).not.toHaveBeenCalled();
        expect(pushNotify.notifyHoopsFinals).not.toHaveBeenCalled();
    });

    // An alert is a nicety; the scoreboard is not.
    test('a notifier that THROWS, or rejects, cannot take the tick down', async () => {
        pushNotify.notifyHoopsEvents.mockImplementation(() => { throw new Error('push exploded'); });
        pushNotify.notifyHoopsFinals.mockRejectedValue(new Error('push rejected'));
        await HoopsGame.create([game(10), game(11, { status: 'scheduled' })]);
        stubBoard([row(10, 'final', 75, 60), row(11, 'in_progress', 2, 0, { period: 1, clock: '19:40' })]);
        const out = await livePoll.run({ now: DURING });
        await flushMicrotasks();
        expect(out.polled).toBe(true);
        expect(out.failed).toBeNull();
        // The finals were still dispatched after the events notifier threw.
        expect(pushNotify.notifyHoopsFinals).toHaveBeenCalledWith([10]);
        expect((await HoopsGame.findOne({ id: 10 }).lean()).status).toBe('final');
        const lines = console.log.mock.calls.map(c => c[0]).join('\n');
        expect(lines).toContain('push exploded');
        expect(lines).toContain('push rejected');
    });

    test('the tick does not wait for the alerts', async () => {
        pushNotify.notifyHoopsFinals.mockReturnValue(new Promise(() => {}));          // never settles
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'final', 75, 60)]);
        expect((await livePoll.run({ now: DURING })).polled).toBe(true);
    });
});

describe('the live poller, after review', () => {
    const stubBoard = (rows) => jest.spyOn(cbbd, 'cbbdGet').mockResolvedValue({ data: rows });

    test('a running score moving is NOT a JobRun; a final is', async () => {
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'in_progress', 40, 41)]);
        await livePoll.run({ now: DURING });
        expect(logged).toEqual([]);                                           // score moved, nothing to record
        cbbd.cbbdGet.mockResolvedValue({ data: [row(10, 'final', 75, 60)] });
        await livePoll.run({ now: new Date(DURING.getTime() + 30e3) });
        expect(logged).toHaveLength(1);
    });

    test('a batch fetches box scores for ITS games only', async () => {
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 2, stored: 2 });
        jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 1 });
        await livePoll.completionWork(SEASON, [{ week: 3, gameIds: [10, 11] }, { week: 4, gameIds: [12] }], DURING.getTime());
        expect(boxScore.ingestRecent).toHaveBeenCalledWith(SEASON, { now: DURING.getTime(), gameIds: [10, 11, 12] });
    });

    test('a batch that could not be scored goes back on the queue', async () => {
        await HoopsGame.create(game(10));
        stubBoard([row(10, 'final', 75, 60)]);
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 1, stored: 1 });
        await livePoll.run({ now: DURING });                                   // queued
        jest.spyOn(scoresJob, 'basketballLeagues')
            .mockResolvedValueOnce([{ league: LEAGUE, season: SEASON }])     // the gate's own lookup
            .mockRejectedValueOnce(new Error('M0 hiccup'));                  // completionWork's
        const out = await livePoll.run({ now: new Date(DURING.getTime() + 10e3) });   // nothing live: drain
        expect(out.failed).toBe('leagues: M0 hiccup');
        expect(livePoll._flush.pendingCount()).toBe(1);                       // kept, not lost
    });
});

describe('the final-guard cannot crash a request', () => {
    test('a failed check fails the write cleanly — a 500, not an escaped rejection', async () => {
        jest.spyOn(cbbd, 'fetchGamesInRange').mockResolvedValue({ games: [{ id: 10, season: SEASON, seasonType: 'regular', startDate: TIP.toISOString(), status: 'final', homeTeamId: 1, awayTeamId: 2, homeTeam: 'Duke', awayTeam: 'Texas', homePoints: 70, awayPoints: 60 }], capHits: [], windows: 1 });
        await HoopsGame.create(game(10));
        jest.spyOn(HoopsGame, 'distinct').mockRejectedValueOnce(new Error('connection reset'));
        const out = await hoopsGames.refreshResults({ season: SEASON, seasonType: 'regular', start: new Date(TIP.getTime() - 3600e3), end: new Date(TIP.getTime() + 3600e3) });
        expect(out.code).toBe(500);
        expect(out.body.message).toMatch(/connection reset/);
    });
});

describe('ingestRecent with gameIds', () => {
    test('narrows the batch to those games', async () => {
        await HoopsGame.create([
            game(10, { status: 'final', homePoints: 75, awayPoints: 60 }),
            game(11, { status: 'final', homePoints: 70, awayPoints: 60 })
        ]);
        const get = jest.spyOn(cbbd, 'cbbdGet').mockResolvedValue({ data: [] });
        const out = await boxScore.ingestRecent(SEASON, { now: DURING.getTime(), gameIds: [11] });
        expect(out.games).toBe(1);
        expect(get).toHaveBeenCalledTimes(2);
    });
});

describe('a stored final is never walked back by a refresh or ingest', () => {
    test('the result fields are kept; the rest of the row still updates', async () => {
        await HoopsGame.create(game(10, { status: 'final', homePoints: 75, awayPoints: 60, homeWinner: true, venue: 'Old' }));
        const ops = [{ updateOne: { filter: { id: 10 }, update: { $set: { id: 10, status: 'in_progress', homePoints: 70, venue: 'New' } }, upsert: true } },
                     { updateOne: { filter: { id: 11 }, update: { $set: { id: 11, status: 'in_progress' } }, upsert: true } }];
        const kept = await hoopsGames.keepStoredFinals(ops);
        expect(kept[0].updateOne.update.$set).toEqual({ id: 10, venue: 'New' });
        expect(kept[1]).toBe(ops[1]);                                          // not stored as final: untouched
    });

    test('a final arriving for a stored final is written as usual', async () => {
        await HoopsGame.create(game(10, { status: 'final', homePoints: 75, awayPoints: 60 }));
        const op = { updateOne: { filter: { id: 10 }, update: { $set: { id: 10, status: 'final', homePoints: 76 } } } };
        expect((await hoopsGames.keepStoredFinals([op]))[0]).toBe(op);         // a corrected final score still lands
    });
});

describe('completionWork', () => {
    test('a box failure does not stop the scoring, and is recorded', async () => {
        jest.spyOn(boxScore, 'ingestRecent').mockRejectedValue(new Error('CBBD 429'));
        const score = jest.spyOn(scoringPass, 'scoreHoopsWeek').mockResolvedValue({ games: 2 });
        const out = await livePoll.completionWork(SEASON, [{ week: 3, gameIds: [1] }], DURING.getTime());
        expect(score).toHaveBeenCalled();
        expect(out.failed).toBe('boxes: CBBD 429');
    });

    test('a capped box window and a failing league are both failures; other leagues still score', async () => {
        await League.create({ code: 'hoops-two', name: 'Two', sport: 'basketball' });
        await seasons.prime();
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ games: 9, stored: 4, capped: true });
        const score = jest.spyOn(scoringPass, 'scoreHoopsWeek').mockImplementation(async (league) => {
            if (league === LEAGUE) throw new Error('boom');
            return { games: 1 };
        });
        const out = await livePoll.completionWork(SEASON, [{ week: 3, gameIds: [1] }], DURING.getTime());
        expect(score).toHaveBeenCalledTimes(2);
        expect(out.failed).toBe('hoops-league wk3: boom');
        expect(out.notes).toContain('hoops-two wk3: 1 game(s)');
    });
});

describe('the nightly safety net', () => {
    const NIGHT = new Date(Date.UTC(2026, 10, 19, 5, 30));

    test('refreshes the last 3 days of results before scoring — only the season types that can have results', async () => {
        const refresh = jest.spyOn(hoopsGames, 'refreshResults').mockResolvedValue({ code: 200, body: { finals: 4, games: 9 } });
        // Mid-season: a game in the window and more still to come, so the
        // regular season is not "just over".
        await HoopsGame.create([game(10), game(11, { startDate: new Date(NIGHT.getTime() + 30 * 24 * 3600e3) })]);
        await scoresJob.run({ now: NIGHT });
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh.mock.calls[0][0]).toMatchObject({ season: SEASON, seasonType: 'regular' });
        expect(refresh.mock.calls[0][0].end.getTime() - refresh.mock.calls[0][0].start.getTime()).toBe(scoresJob.LOOKBACK_MS);

        refresh.mockClear();
        await HoopsGame.create(game(20, { seasonType: 'postseason', startDate: new Date(NIGHT.getTime() - 3600e3) }));
        await scoresJob.run({ now: NIGHT });
        expect(refresh.mock.calls.map(c => c[0].seasonType)).toEqual(['regular', 'postseason']);
    });

    test('March: only postseason in the window — regular is not asked for (it 422ed every night)', async () => {
        const refresh = jest.spyOn(hoopsGames, 'refreshResults').mockResolvedValue({ code: 200, body: { finals: 1, games: 1 } });
        await HoopsGame.create([
            game(10, { startDate: new Date(NIGHT.getTime() - 10 * 24 * 3600e3) }),                     // regular season over
            game(20, { seasonType: 'postseason', startDate: new Date(NIGHT.getTime() - 3600e3) })
        ]);
        await scoresJob.run({ now: NIGHT });
        expect(refresh.mock.calls.map(c => c[0].seasonType)).toEqual(['postseason']);
    });

    test('just after the regular season, postseason is asked for even before any bracket game is stored', async () => {
        await HoopsGame.create(game(10, { startDate: new Date(NIGHT.getTime() - 5 * 24 * 3600e3) }));
        const t = await scoresJob.seasonTypesToRefresh(SEASON, new Date(NIGHT.getTime() - scoresJob.LOOKBACK_MS), NIGHT);
        expect(t).toEqual(['postseason']);
    });

    test('off-season (nothing scheduled, nothing just ended): no call at all', async () => {
        await HoopsGame.create(game(10, { startDate: new Date(NIGHT.getTime() - 200 * 24 * 3600e3) }));
        const t = await scoresJob.seasonTypesToRefresh(SEASON, new Date(NIGHT.getTime() - scoresJob.LOOKBACK_MS), NIGHT);
        expect(t).toEqual([]);
    });

    test('a failed refresh is a job ERROR — the failure is not swallowed', async () => {
        jest.spyOn(hoopsGames, 'refreshResults').mockResolvedValue({ code: 422, body: { message: 'CBBD returned no games' } });
        await HoopsGame.create(game(10, { status: 'final', homePoints: 70, awayPoints: 60, startDate: new Date(NIGHT.getTime() - 3600e3) }));
        jest.spyOn(scoringPass, 'scoreHoopsWeek');
        await scoresJob.run({ now: NIGHT });
        expect(logged.some(l => l.status === 'error' && l.msg.includes('refresh 422: CBBD returned no games'))).toBe(true);
    });

    test('a refresh that throws is recorded too', async () => {
        jest.spyOn(hoopsGames, 'refreshResults').mockRejectedValue(new Error('socket hang up'));
        await HoopsGame.create(game(10, { status: 'final', homePoints: 70, awayPoints: 60, startDate: new Date(NIGHT.getTime() - 3600e3) }));
        await scoresJob.run({ now: NIGHT });
        expect(logged.some(l => l.status === 'error' && l.msg.includes('refresh: socket hang up'))).toBe(true);
    });
});

describe('scheduling', () => {
    test('the basketball poller rides the same opt-in as football\'s, every 10 seconds', () => {
        const { HOOPS_LIVE_POLL_SCHEDULE, JOB_SCHEDULES } = require('../modules/scheduler');
        expect(HOOPS_LIVE_POLL_SCHEDULE).toMatchObject({ job: 'hoops-live', rule: { second: [0, 10, 20, 30, 40, 50] } });
        expect(JOB_SCHEDULES.find(s => s.job === 'hoops-live')).toBeUndefined();     // not always-on
    });
});

describe('the refresh\'s "games were due" guard', () => {
    // It counted every stored game in the window whatever its season type,
    // so an empty REGULAR fetch in March (only tournament games left) was
    // reported as CBBD failing — every night of the tournament.
    test('counts only the season type that was asked for', async () => {
        jest.spyOn(cbbd, 'fetchGamesInRange').mockResolvedValue({ games: [], capHits: [], windows: 1 });
        const start = new Date(TIP.getTime() - 3600e3), end = new Date(TIP.getTime() + 3600e3);
        await HoopsGame.create(game(20, { seasonType: 'postseason' }));
        expect((await hoopsGames.refreshResults({ season: SEASON, seasonType: 'regular', start, end })).code).toBe(200);
        expect((await hoopsGames.refreshResults({ season: SEASON, seasonType: 'postseason', start, end })).code).toBe(422);
    });
});

describe('a live game never runs backwards', () => {
    const live = { status: 'in_progress', homePoints: 60, awayPoints: 55, period: 2, clock: '5:00' };

    test('an in-progress game is never sent back to scheduled (no second tip-off)', () => {
        expect(scoreboard.updateFor(row(1, 'scheduled', 0, 0), live)).toBeNull();
    });
    test('fewer points at the same game time, or less game played, is ignored', () => {
        expect(scoreboard.updateFor(row(1, 'in_progress', 58, 55, { clock: '5:00' }), live)).toBeNull();
        expect(scoreboard.updateFor(row(1, 'in_progress', 60, 53, { clock: '5:00' }), live)).toBeNull();
        expect(scoreboard.updateFor(row(1, 'in_progress', 60, 55, { clock: '6:10' }), live)).toBeNull();
        expect(scoreboard.updateFor(row(1, 'in_progress', 60, 55, { period: 1, clock: '1:00' }), live)).toBeNull();
    });
    test('moving forward still writes; a row with no clock is judged on its half and points', () => {
        expect(scoreboard.updateFor(row(1, 'in_progress', 62, 55, { clock: '4:30' }), live)).toMatchObject({ homePoints: 62, clock: '4:30' });
        expect(scoreboard.updateFor(row(1, 'in_progress', 62, 55, { period: 1, clock: null }), live)).toBeNull();
        const half = { status: 'in_progress', homePoints: 30, awayPoints: 28, period: 1, clock: '0:00' };
        expect(scoreboard.updateFor(row(1, 'in_progress', 30, 28, { period: 1, clock: null }), half)).not.toBeNull();
    });
    // QA on this PR: refusing every lower score froze the clock for the rest
    // of the game after one reviewed basket, and crunch time never fired.
    test('a score correction goes through once the clock has moved on', () => {
        expect(scoreboard.updateFor(row(1, 'in_progress', 59, 55, { clock: '4:40' }), live)).toMatchObject({ homePoints: 59, clock: '4:40' });
    });
    test('a final always goes through, even with a lower score than ESPN gave us', () => {
        expect(scoreboard.updateFor(row(1, 'final', 59, 55), live)).toMatchObject({ status: 'final', homePoints: 59, homeWinner: true });
    });
});

describe('ESPN laid over the CBBD scoreboard', () => {
    const espnEvent = (home, away, o = {}) => Object.assign({
        period: 2, clock: '6:10', home: { points: home, lineScores: [30, home - 30] }, away: { points: away, lineScores: [28, away - 28] }
    }, o);
    const espnMap = (entries) => new Map(Object.entries(entries));

    test('ESPN tips a game CBBD still has scheduled, and the tip-off alert fires from it', async () => {
        await HoopsGame.create(game(10, { sourceId: '401900010' }));
        const out = await scoreboard.applyScoreboard([row(10, 'scheduled', 0, 0)],
            { espn: espnMap({ 401900010: espnEvent(4, 2, { period: 1, clock: '18:40' }) }) });
        expect(out).toMatchObject({ updated: 1, fromEspn: 1 });
        expect(out.events[10]).toEqual([expect.objectContaining({ type: 'tipoff' })]);
        expect(await HoopsGame.findOne({ id: 10 }).lean()).toMatchObject({ status: 'in_progress', homePoints: 4, awayPoints: 2, period: 1, clock: '18:40' });
    });

    test('a running game takes ESPN\'s newer score and clock; the next CBBD-only tick cannot undo it', async () => {
        await HoopsGame.create(game(11, { sourceId: '401900011', status: 'in_progress', homePoints: 50, awayPoints: 48, period: 2, clock: '8:43' }));
        await scoreboard.applyScoreboard([row(11, 'in_progress', 50, 48)], { espn: espnMap({ 401900011: espnEvent(55, 50) }) });
        expect(await HoopsGame.findOne({ id: 11 }).lean()).toMatchObject({ homePoints: 55, awayPoints: 50, clock: '6:10' });
        // ESPN down this tick: CBBD's older row arrives alone and is ignored.
        const out = await scoreboard.applyScoreboard([row(11, 'in_progress', 52, 48, { clock: '7:30' })]);
        expect(out.updated).toBe(0);
        expect(await HoopsGame.findOne({ id: 11 }).lean()).toMatchObject({ homePoints: 55, clock: '6:10' });
    });

    test('ESPN never makes a game final — CBBD\'s final is what queues the scoring', async () => {
        await HoopsGame.create(game(12, { sourceId: '401900012', status: 'in_progress', homePoints: 70, awayPoints: 66, period: 2, clock: '0:30' }));
        const out = await scoreboard.applyScoreboard([row(12, 'in_progress', 70, 66, { clock: '0:30' })],
            { espn: espnMap({ 401900012: espnEvent(74, 68, { clock: '0:00' }) }) });
        expect(out.newlyFinal).toEqual([]);
        expect((await HoopsGame.findOne({ id: 12 }).lean()).status).toBe('in_progress');
        const fin = await scoreboard.applyScoreboard([row(12, 'final', 74, 68)], { espn: espnMap({ 401900012: espnEvent(74, 68, { clock: '0:00' }) }) });
        expect(fin.newlyFinal.map(g => g.id)).toEqual([12]);
    });

    test('at a neutral site ESPN\'s home can be our away: scores land by team (FAMU v FSU, 2 Nov 2026)', async () => {
        await HoopsTeam.create([{ id: 1, season: SEASON, school: 'Duke', sourceId: '150' }, { id: 2, season: SEASON, school: 'Texas', sourceId: '251' }]);
        await HoopsGame.create(game(17, { sourceId: '401900017', status: 'in_progress', homePoints: 30, awayPoints: 60, period: 2, clock: '8:43' }));
        const espnFlipped = espnEvent(75, 37, { home: { points: 75, lineScores: [54, 21], espnTeam: '251' }, away: { points: 37, lineScores: [27, 10], espnTeam: '150' } });
        await scoreboard.applyScoreboard([row(17, 'in_progress', 30, 60)], { espn: espnMap({ 401900017: espnFlipped }) });
        expect(await HoopsGame.findOne({ id: 17 }).lean()).toMatchObject({ homePoints: 37, awayPoints: 75 });
    });

    // A swapped row is flipped BEFORE ESPN is laid over it, and ESPN's points
    // land by team: Texas listed at home by CBBD, at home by ESPN too, still
    // our away side.
    test('a swapped row takes ESPN\'s running score by team when both ESPN ids are known', async () => {
        await HoopsTeam.create([{ id: 1, season: SEASON, school: 'Duke', sourceId: '150' }, { id: 2, season: SEASON, school: 'Texas', sourceId: '251' }]);
        await HoopsGame.create(game(18, { sourceId: '401900018', status: 'in_progress', homePoints: 40, awayPoints: 30, period: 2, clock: '8:43' }));
        const cbbdSwapped = row(18, 'in_progress', 30, 40, { homeTeam: { id: 2, points: 30 }, awayTeam: { id: 1, points: 40 } });
        const espnTexasHome = espnEvent(33, 44, { home: { points: 33, espnTeam: '251' }, away: { points: 44, espnTeam: '150' } });
        const out = await scoreboard.applyScoreboard([cbbdSwapped], { espn: espnMap({ 401900018: espnTexasHome }) });
        expect(out).toMatchObject({ swapped: 1, fromEspn: 1 });
        expect(await HoopsGame.findOne({ id: 18 }).lean()).toMatchObject({ homePoints: 44, awayPoints: 33, clock: '6:10' });
    });

    // Without both ESPN ids the overlay would side ESPN by ESPN's own home
    // and away, the very thing the feeds disagree on for a swapped game.
    test('a swapped row skips ESPN when a team\'s ESPN id is unknown', async () => {
        await HoopsGame.create(game(19, { sourceId: '401900019', status: 'in_progress', homePoints: 40, awayPoints: 30, period: 2, clock: '8:43' }));
        const cbbdSwapped = row(19, 'in_progress', 32, 42, { clock: '7:00', homeTeam: { id: 2, points: 32 }, awayTeam: { id: 1, points: 42 } });
        const espnTexasHome = espnEvent(35, 46, { home: { points: 35 }, away: { points: 46 } });
        const out = await scoreboard.applyScoreboard([cbbdSwapped], { espn: espnMap({ 401900019: espnTexasHome }) });
        expect(out).toMatchObject({ swapped: 1, fromEspn: 0, updated: 1 });
        expect(await HoopsGame.findOne({ id: 19 }).lean()).toMatchObject({ homePoints: 42, awayPoints: 32, clock: '7:00' });
    });

    test('a game with no sourceId, or one ESPN does not list, is CBBD\'s alone', async () => {
        await HoopsGame.create([game(13), game(14, { sourceId: '401900014' })]);
        const out = await scoreboard.applyScoreboard([row(13, 'in_progress', 10, 8), row(14, 'in_progress', 12, 9)],
            { espn: espnMap({ 999: espnEvent(40, 30) }) });
        expect(out).toMatchObject({ updated: 2, fromEspn: 0 });
        expect(await HoopsGame.findOne({ id: 13 }).lean()).toMatchObject({ homePoints: 10 });
    });

    test('the poller asks ESPN for the live game\'s Eastern day and applies what it says', async () => {
        await HoopsGame.create(game(15, { sourceId: '401900015' }));
        jest.spyOn(cbbd, 'cbbdGet').mockResolvedValue({ data: [row(15, 'scheduled', 0, 0)] });
        espnBoard.fetchDay.mockResolvedValue(espnMap({ 401900015: espnEvent(6, 3, { period: 1, clock: '17:00' }) }));
        const out = await livePoll.run({ now: DURING });
        expect(espnBoard.fetchDay).toHaveBeenCalledWith('2026-11-17');      // TIP is 7 PM Eastern on the 17th
        expect(out.summary).toContain('1 ahead on ESPN');
        expect(await HoopsGame.findOne({ id: 15 }).lean()).toMatchObject({ status: 'in_progress', homePoints: 6 });
    });

    test('an ESPN outage costs nothing but speed: CBBD still applies, no JobRun error, logged once', async () => {
        await HoopsGame.create(game(16, { sourceId: '401900016' }));
        jest.spyOn(cbbd, 'cbbdGet').mockResolvedValue({ data: [row(16, 'in_progress', 20, 18)] });
        espnBoard.fetchDay.mockRejectedValue(new Error('ESPN scoreboard 2026-11-17 503'));
        const out = await livePoll.run({ now: DURING });
        expect(out.failed).toBeNull();
        expect(out.summary).toContain('ESPN unavailable: ESPN scoreboard 2026-11-17 503');
        expect(await HoopsGame.findOne({ id: 16 }).lean()).toMatchObject({ homePoints: 20 });
        await livePoll.run({ now: new Date(DURING.getTime() + 10000) });
        expect(console.log.mock.calls.filter(c => String(c[0]).includes('ESPN scoreboard unavailable'))).toHaveLength(1);
        expect(logged.filter(l => l.status === 'error')).toEqual([]);
    });
});
