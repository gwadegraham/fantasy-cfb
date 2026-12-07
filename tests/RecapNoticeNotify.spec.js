// The fan-out half of the "your weekly recap is ready" push:
// modules/push-notify.js notifyRecapReady, against an in-memory Mongo.
//
// The recap itself comes from GET /standings/recap, which needs the whole
// league's season plus games, spreads, rankings and weather to place one
// manager's week in context. That endpoint has its own coverage; here it is
// stubbed at the network seam so these tests are about WHO gets told and
// WHETHER they get told twice.

jest.mock('web-push', () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(() => Promise.resolve({ statusCode: 201 }))
}));

process.env.YEAR = '2026';
process.env.URL = 'http://test.local';
process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

const webpush = require('web-push');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const User = require('../models/user');
const Franchise = require('../models/franchise');
const push = require('../modules/push-notify');
const CfpBracket = require('../models/cfpBracket');

useMongo();

const SEASON = 2026;
const LEAGUE = 'graham-league';
// A Monday in September — inside the Aug–Jan recap season the in-app popup uses.
const MONDAY = Date.parse('2026-09-28T12:05:00Z');
// July: the offseason, when the popup stays quiet and so should this.
const OFFSEASON = Date.parse('2026-07-13T12:05:00Z');

const device = (tag) => ({
    endpoint: `https://web.push.apple.com/${tag}`,
    keys: { p256dh: 'BPublicKeyBytes', auth: 'AuthSecret' },
    userAgent: 'iPhone', createdAt: new Date()
});

async function manager(first, extra = {}) {
    const seeded = await User.create(Object.assign({
        firstName: first, lastName: 'Test', league: LEAGUE,
        pushSubscriptions: [device(first)],
        seasons: [{ season: SEASON, teams: [] }]
    }, extra));
    await mirrorUsers();
    return seeded;
}

const recap = (o) => Object.assign({ week: 4, effWeek: 4, label: 'Week 4', score: 26, rank: 2 }, o);

// Route every recap lookup to one payload, or to a per-user map keyed by id.
function stubRecap(payloadOrFn, status = 200) {
    global.fetch = jest.fn((url) => {
        const id = String(url).split('/').pop();
        const body = typeof payloadOrFn === 'function' ? payloadOrFn(id) : payloadOrFn;
        return Promise.resolve({ status, json: () => Promise.resolve(body) });
    });
}

const payloads = () => webpush.sendNotification.mock.calls.map(c => JSON.parse(c[1]));

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    webpush.sendNotification.mockClear();
    stubRecap({ recaps: [recap()] });
});
afterEach(() => jest.restoreAllMocks());

describe('notifyRecapReady — who gets one', () => {
    it('tells a subscribed manager their week is written up', async () => {
        await manager('Ann');

        const res = await push.notifyRecapReady(MONDAY);

        expect(res).toMatchObject({ due: 1, sent: 1 });
        expect(payloads()[0].type).toBe('recapReady');
        expect(payloads()[0].title).toBe('📖 Week 4 recap is ready');
        expect(payloads()[0].body).toBe('See how your week went — tap to read it.');
    });

    it('skips a manager who muted this alert type', async () => {
        await manager('Ann', { pushPrefs: { recapReady: false } });
        expect(await push.notifyRecapReady(MONDAY)).toMatchObject({ due: 0, sent: 0 });
    });

    it('still tells a manager who muted the noisy in-game alerts', async () => {
        await manager('Ann', { pushPrefs: { score: false, leadChange: false, final: false } });
        expect(await push.notifyRecapReady(MONDAY)).toMatchObject({ sent: 1 });
    });

    it('skips a manager with no registered device', async () => {
        await manager('Ann', { pushSubscriptions: [] });
        expect(await push.notifyRecapReady(MONDAY)).toMatchObject({ due: 0, sent: 0 });
    });

    // Unlike the Captain lock there is no per-league gate — both leagues get
    // recaps — so a manager in the classic league is told too.
    it('is not gated on a league opting into Captain or H2H', async () => {
        await manager('Ann', { league: 'claunts-league' });
        expect(await push.notifyRecapReady(MONDAY)).toMatchObject({ sent: 1 });
    });

    // An empty recap list is the preseason answering honestly.
    it('says nothing when the season has not been played', async () => {
        stubRecap({ recaps: [] });
        await manager('Ann');
        expect(await push.notifyRecapReady(MONDAY)).toMatchObject({ due: 0, sent: 0 });
    });

    it('stays quiet in the offseason, like the in-app popup', async () => {
        await manager('Ann');
        expect(await push.notifyRecapReady(OFFSEASON)).toMatchObject({ skipped: 'offseason', sent: 0 });
    });

    // Each manager is pointed at their OWN profile. The body is identical by
    // design — it contains nothing from the recap — so the url is what proves
    // this is per-manager rather than one payload sent twice.
    it('points each manager at their own profile', async () => {
        const ann = await manager('Ann');
        const bob = await manager('Bob');
        stubRecap(id => ({
            recaps: [recap(String(ann._id) === id ? { score: 26, rank: 2 } : { score: 11, rank: 6 })]
        }));

        await push.notifyRecapReady(MONDAY);

        expect(payloads().map(p => p.url).sort())
            .toEqual([`/userHome?user=${ann._id}&league=${LEAGUE}#recap`, `/userHome?user=${bob._id}&league=${LEAGUE}#recap`].sort());
        // Two very different weeks, and neither notification says so.
        expect(new Set(payloads().map(p => p.body)).size).toBe(1);
    });
});

// The dedupe has to survive the #313 phase 3 split. While the account and the
// franchise were one document, a misrouted write was invisible.
//
// This is the single write in the app whose failure cannot be undone. The ledger
// is read from the franchise; if it is written to the ACCOUNT instead, the
// dedupe never sees its own writes and EVERY eligible manager is told their
// recap is ready again on every tick, forever. Flipping the flag back does not
// unsend them.
//
// Verified as a gap first: routing this write to the account passed all 94 tests
// in the four specs that touch it.
describe('the send ledger dedupes off the FRANCHISE (#313 phase 3)', () => {
    const migration = require('../modules/account-migration');

    it('a second tick sends nothing', async () => {
        await manager('Ann');

        const first = await push.notifyRecapReady(MONDAY);
        const second = await push.notifyRecapReady(MONDAY + 12 * 3600 * 1000);

        expect(first.sent).toBe(1);
        expect(second).toMatchObject({ due: 0, sent: 0 });
        expect(payloads()).toHaveLength(1);
    });

    it('the notice is recorded on the FRANCHISE, where the read looks', async () => {
        // The dedupe test above would also pass if the ledger were written
        // somewhere the read happens to reach by accident. This pins the
        // document, which is the thing that actually has to be right.
        const ann = await manager('Ann');

        await push.notifyRecapReady(MONDAY);

        const fr = await Franchise.findOne({ accountId: ann._id }).lean();
        expect(fr.recapNotices).toHaveLength(1);
        expect(fr.recapNotices[0]).toMatchObject({ season: SEASON, week: 4 });

        const acct = await require('../models/account').findById(ann._id).lean();
        expect(acct.recapNotices).toBeUndefined();
    });
});

describe('notifyRecapReady — exactly once per week', () => {
    it('does not tell the same manager twice about one recap', async () => {
        await manager('Ann');

        const first = await push.notifyRecapReady(MONDAY);
        const second = await push.notifyRecapReady(MONDAY + 12 * 3600 * 1000);   // the evening retry

        expect(first.sent).toBe(1);
        expect(second).toMatchObject({ due: 0, sent: 0 });
        expect(payloads()).toHaveLength(1);
    });

    it('records the notice against the season and week', async () => {
        const ann = await manager('Ann');
        await push.notifyRecapReady(MONDAY);

        const saved = await Franchise.findOne({ accountId: ann._id }).lean();
        expect(saved.recapNotices).toHaveLength(1);
        expect(saved.recapNotices[0]).toMatchObject({ season: SEASON, week: 4 });
    });

    // Dedupe is on the recap's WEEK, not on when the job ran — so a week whose
    // scoring was late is still announced by the retry rather than skipped.
    it('announces the next week when one arrives', async () => {
        await manager('Ann');
        await push.notifyRecapReady(MONDAY);
        webpush.sendNotification.mockClear();

        stubRecap({ recaps: [recap(), recap({ week: 5, effWeek: 5, label: 'Week 5' })] });
        const res = await push.notifyRecapReady(MONDAY + 7 * 24 * 3600 * 1000);

        expect(res.sent).toBe(1);
        expect(payloads()[0].title).toBe('📖 Week 5 recap is ready');
    });

    it('does not log a notice that reached no device', async () => {
        const ann = await manager('Ann');
        webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));

        const res = await push.notifyRecapReady(MONDAY);

        expect(res.sent).toBe(0);
        const saved = await Franchise.findOne({ accountId: ann._id }).lean();
        expect(saved.recapNotices || []).toHaveLength(0);
    });
});

describe('notifyRecapReady — degrading', () => {
    // One manager's recap failing must not cost everyone else theirs.
    it('skips a manager whose recap lookup fails and carries on', async () => {
        const ann = await manager('Ann');
        await manager('Bob');
        global.fetch = jest.fn((url) => String(url).endsWith(String(ann._id))
            ? Promise.resolve({ status: 500, json: () => Promise.resolve({ message: 'boom' }) })
            : Promise.resolve({ status: 200, json: () => Promise.resolve({ recaps: [recap()] }) }));

        const res = await push.notifyRecapReady(MONDAY);

        expect(res).toMatchObject({ due: 1, sent: 1 });
    });

    it('never throws when the recap endpoint is unreachable', async () => {
        global.fetch = jest.fn(() => Promise.reject(new Error('ECONNREFUSED')));
        await manager('Ann');

        await expect(push.notifyRecapReady(MONDAY)).resolves.toMatchObject({ sent: 0 });
    });
});

// A basketball league (#558): its own season number and its own window. The
// 2026-27 basketball season is 2027 while football is 2026, and it runs
// Nov–Apr — so the football season and the Aug–Jan gate asked a hoops league
// about a year it has no entry for, and went silent through March.
describe('notifyRecapReady — a basketball league', () => {
    const League = require('../models/league');
    const SportSeason = require('../models/sportSeason');
    const seasons = require('../modules/active-season');
    const HOOPS = 'hoops-league';
    // A Monday in March, outside football's window and inside basketball's.
    const MARCH_MONDAY = Date.parse('2027-03-15T12:05:00Z');

    beforeEach(async () => {
        await League.create([
            { code: HOOPS, name: 'Hardwood Heroes', sport: 'basketball' },
            { code: LEAGUE, name: 'Graham League', sport: 'football' }
        ]);
        await SportSeason.create([
            { sport: 'football', season: 2026, status: 'complete' },
            { sport: 'basketball', season: 2027, status: 'in-season' }
        ]);
        await seasons.prime();
    });
    afterEach(() => seasons._reset());

    const hooper = (first) => manager(first, { league: HOOPS, seasons: [{ season: 2027, teams: [] }] });

    it('asks about the league\'s OWN season and sends in March', async () => {
        await hooper('Hal');

        const res = await push.notifyRecapReady(MARCH_MONDAY);

        expect(res).toMatchObject({ due: 1, sent: 1 });
        expect(String(global.fetch.mock.calls[0][0])).toContain(`/standings/recap/${HOOPS}/2027/`);
    });

    // One login can hold both franchises; /userHome shows the SELECTED league,
    // so the link has to name this one or the hoops push opens football's recap.
    it('links to the basketball league\'s recap, tagged apart from football\'s', async () => {
        const hal = await hooper('Hal');
        await push.notifyRecapReady(MARCH_MONDAY);

        expect(payloads()[0].url).toBe(`/userHome?user=${hal._id}&league=${HOOPS}#recap`);
        expect(payloads()[0].tag).toBe(`recap-${HOOPS}-w4`);
    });

    it('logs the notice against the basketball season', async () => {
        const hal = await hooper('Hal');
        await push.notifyRecapReady(MARCH_MONDAY);

        const saved = await Franchise.findOne({ accountId: hal._id, league: HOOPS }).lean();
        expect(saved.recapNotices.map(n => n.season)).toEqual([2027]);
    });

    it('leaves a football league quiet in March', async () => {
        await manager('Ann');                                   // football, 2026
        await hooper('Hal');

        await push.notifyRecapReady(MARCH_MONDAY);

        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(String(global.fetch.mock.calls[0][0])).toContain(`/${HOOPS}/`);
    });

    // Last basketball season (2025-26) is numbered 2026 — the same number as
    // this football season — so a hoops franchise still holding it matched the
    // football query and was pushed a stale recap in September.
    it('leaves a basketball league quiet in September', async () => {
        await manager('Hal', { league: HOOPS, seasons: [{ season: 2026, teams: [] }, { season: 2027, teams: [] }] });
        await manager('Ann');

        await push.notifyRecapReady(MONDAY);

        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(String(global.fetch.mock.calls[0][0])).toContain(`/${LEAGUE}/2026/`);
    });
});

// Football's weekly recaps end where the Regular Season Recap begins: once the
// season's CFP bracket is stored, no more "your week is written up" pushes —
// not for conference championship week, not for the bowls.
describe('notifyRecapReady — after the Regular Season Recap', () => {
    const DEC_MONDAY = Date.parse('2026-12-07T13:05:00Z');

    it('still tells a football manager before the bracket is stored', async () => {
        await manager('Ann');
        expect(await push.notifyRecapReady(DEC_MONDAY)).toMatchObject({ sent: 1 });
    });

    it('is quiet for a football league once the bracket is stored', async () => {
        await manager('Ann');
        await CfpBracket.create({ season: SEASON, teamCount: 12, participants: [{ teamId: 1, school: 'Georgia', seed: 1 }] });
        expect(await push.notifyRecapReady(DEC_MONDAY)).toMatchObject({ due: 0, sent: 0 });
    });

    it('an empty bracket shell does not count as stored', async () => {
        await manager('Ann');
        await CfpBracket.create({ season: SEASON, teamCount: 12, participants: [] });
        expect(await push.notifyRecapReady(DEC_MONDAY)).toMatchObject({ sent: 1 });
    });
});
