// Push to the iOS app: the APNs sender (modules/apns.js), how the app's devices
// register (routes/users.js /me/push) and how sendToUser treats them beside
// browser subscriptions. Apple is faked at http2.connect.

jest.mock('web-push', () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(() => Promise.resolve({ statusCode: 201 }))
}));

const crypto = require('crypto');
const http2 = require('http2');
const { EventEmitter } = require('events');
const express = require('express');
const request = require('supertest');
const webpush = require('web-push');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

process.env.VAPID_PUBLIC_KEY = 'test-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-private-key';

const { useMongo } = require('./helpers/mongo');
const Account = require('../models/account');
const Franchise = require('../models/franchise');
const PushLog = require('../models/pushLog');
const apns = require('../modules/apns');
const push = require('../modules/push-notify');
const delivery = require('../modules/push-delivery');
const usersRouter = require('../routes/users');

useMongo();

const TOKEN = 'ab12'.repeat(16);
const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CampusClashApp';
const WEB = 'https://web.push.apple.com/phone-endpoint';

// ---- fake Apple -------------------------------------------------------------

let requests;
let sessions;
let answer; // (request) => { status, reason } | { silent } | { error }

function fakeConnect(host) {
    const session = new EventEmitter();
    session.closed = false;
    session.close = () => { session.closed = true; session.emit('close'); };
    session.setTimeout = (ms, fn) => { session.idle = fn; };
    session.request = headers => {
        const req = new EventEmitter();
        req.setEncoding = () => {};
        req.setTimeout = (ms, fn) => { req.expire = fn; };
        req.close = () => {};
        req.end = body => {
            const sent = { host, headers, body: JSON.parse(body) };
            requests.push(sent);
            const out = answer(sent);
            setImmediate(() => {
                if (out.silent) return req.expire();
                if (out.error) return req.emit('error', new Error(out.error));
                req.emit('response', { ':status': out.status });
                if (out.reason) req.emit('data', JSON.stringify({ reason: out.reason }));
                if (out.raw) req.emit('data', out.raw);
                req.emit('end');
            });
        };
        return req;
    };
    sessions.push(session);
    return session;
}

const ok = () => ({ status: 200 });

beforeEach(() => {
    process.env.APNS_KEY = PEM;
    process.env.APNS_KEY_ID = 'KEYID12345';
    process.env.APNS_TEAM_ID = 'TEAMID1234';
    delete process.env.APNS_ENV;
    delete process.env.APNS_BUNDLE_ID;
    requests = [];
    sessions = [];
    answer = ok;
    apns._reset();
    webpush.sendNotification.mockClear();
    jest.spyOn(http2, 'connect').mockImplementation(fakeConnect);
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

// ---- the sender -------------------------------------------------------------

describe('apns.send', () => {
    test('stops trying when the alert says it is stale', async () => {
        const secs = () => Number(requests[requests.length - 1].headers['apns-expiration']) - Math.floor(Date.now() / 1000);
        await apns.send(TOKEN, {}, { ttl: 900 });
        expect(Math.abs(secs() - 900)).toBeLessThanOrEqual(2);
        await apns.send(TOKEN, {});
        expect(Math.abs(secs() - 86400)).toBeLessThanOrEqual(2);
    });

    test('posts the alert to production with a signed provider token', async () => {
        const out = await apns.send(TOKEN, { title: 'T', body: 'B', url: '/game/1', tag: 'game-1', type: 'score', sid: 's1' });

        expect(out).toEqual({ statusCode: 200, env: 'production' });
        const [sent] = requests;
        expect(sent.host).toBe(apns.HOSTS.production);
        expect(sent.headers).toMatchObject({
            ':path': `/3/device/${TOKEN}`, 'apns-topic': 'io.campusclash.app',
            'apns-push-type': 'alert', 'apns-collapse-id': 'game-1'
        });
        expect(sent.body).toEqual({
            aps: { alert: { title: 'T', body: 'B' }, sound: 'default', 'thread-id': 'game-1' },
            url: '/game/1', type: 'score', sid: 's1'
        });

        const [head, claims, signature] = sent.headers.authorization.replace('bearer ', '').split('.');
        expect(JSON.parse(Buffer.from(head, 'base64url'))).toEqual({ alg: 'ES256', kid: 'KEYID12345' });
        expect(JSON.parse(Buffer.from(claims, 'base64url')).iss).toBe('TEAMID1234');
        expect(crypto.verify('sha256', Buffer.from(`${head}.${claims}`),
            { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true);
    });

    test('fills in a bare payload and takes a key written on one line', async () => {
        process.env.APNS_KEY = PEM.replace(/\n/g, '\\n');
        process.env.APNS_BUNDLE_ID = 'io.example.other';
        await apns.send(TOKEN, {});
        expect(requests[0].headers['apns-topic']).toBe('io.example.other');
        expect(requests[0].headers['apns-collapse-id']).toBeUndefined();
        expect(requests[0].body.aps.alert).toEqual({ title: 'Campus Clash', body: '' });
        expect(requests[0].body.url).toBe('/standings');
    });

    test('is configured only with all three values', () => {
        expect(apns.isConfigured()).toBe(true);
        delete process.env.APNS_TEAM_ID;
        expect(apns.isConfigured()).toBe(false);
    });

    test('reuses the token for 50 minutes, then signs a new one', () => {
        const first = apns.providerToken(1000000);
        expect(apns.providerToken(1000000 + 49 * 60000)).toBe(first);
        expect(apns.providerToken(1000000 + 51 * 60000)).not.toBe(first);
    });

    test('reuses one connection, and opens another once it has gone idle', async () => {
        await apns.send(TOKEN, {});
        await apns.send(TOKEN, {});
        expect(sessions).toHaveLength(1);
        sessions[0].idle();
        expect(sessions[0].closed).toBe(true);
        await apns.send(TOKEN, {});
        expect(sessions).toHaveLength(2);
    });

    test('tries the other environment for a token from an Xcode build', async () => {
        answer = sent => sent.host === apns.HOSTS.sandbox ? { status: 200 } : { status: 400, reason: 'BadDeviceToken' };
        expect((await apns.send(TOKEN, {})).env).toBe('sandbox');
        expect(requests.map(r => r.host)).toEqual([apns.HOSTS.production, apns.HOSTS.sandbox]);
    });

    test('starts with the environment that worked, or APNS_ENV', async () => {
        await apns.send(TOKEN, {}, { env: 'sandbox' });
        process.env.APNS_ENV = 'sandbox';
        await apns.send(TOKEN, {});
        expect(requests.map(r => r.host)).toEqual([apns.HOSTS.sandbox, apns.HOSTS.sandbox]);
    });

    test.each([
        ['a token neither environment knows', { status: 400, reason: 'BadDeviceToken' }, true],
        ['an uninstalled app', { status: 410, reason: 'Unregistered' }, true],
        ['a wrong bundle id', { status: 400, reason: 'DeviceTokenNotForTopic' }, false],
        ['a refused key', { status: 403, reason: 'InvalidProviderToken' }, false],
        ['an expired provider token', { status: 403, reason: 'ExpiredProviderToken' }, false],
        ['an unreadable answer', { status: 500, raw: 'oops' }, false]
    ])('marks only a dead token gone: %s', async (name, out, gone) => {
        answer = () => out;
        await expect(apns.send(TOKEN, {})).rejects.toMatchObject({ statusCode: out.status, gone });
    });

    test('fails on a timeout or a broken connection', async () => {
        answer = () => ({ silent: true });
        await expect(apns.send(TOKEN, {})).rejects.toThrow('timed out');
        answer = () => ({ error: 'socket hang up' });
        await expect(apns.send(TOKEN, {})).rejects.toThrow('socket hang up');
    });
});

// ---- registration and delivery ----------------------------------------------

function appFor(acct) {
    const a = express();
    a.use(express.json());
    a.use((req, res, next) => {
        req.oidc = { isAuthenticated: () => true, user: { user_metadata: { roles: [], metadata: { userId: String(acct._id) } } } };
        next();
    });
    a.use('/users', usersRouter);
    return a;
}

async function manager(firstName, pushSubscriptions) {
    const acct = await Account.create({ firstName, lastName: 'Test', email: `${firstName}@example.invalid`, pushSubscriptions });
    await Franchise.create({ accountId: acct._id, league: 'graham-league', seasons: [{ season: 2026, teams: [] }] });
    return acct;
}

const devices = async acct => (await Account.findById(acct._id).lean()).pushSubscriptions || [];
const register = (acct, token = TOKEN) => request(appFor(acct)).post('/users/me/push')
    .set('User-Agent', APP_UA).send({ apns: { token } });

describe('registering the app', () => {
    test('stores the token beside browser subscriptions, without keys', async () => {
        const acct = await manager('Trevor', [{ endpoint: WEB, keys: { p256dh: 'p', auth: 'a' } }]);
        const res = await register(acct, TOKEN.toUpperCase());

        expect(res.status).toBeLessThan(300);
        const stored = await devices(acct);
        expect(stored.map(s => s.endpoint)).toEqual([WEB, `apns:${TOKEN}`]);
        expect(stored[1]).toMatchObject({ kind: 'apns', userAgent: APP_UA });
        expect(stored[1].keys).toBeUndefined();
        expect(delivery.deviceLabel(APP_UA)).toBe('iPhone · App');
    });

    test('registering twice keeps one device', async () => {
        const acct = await manager('Trevor');
        await register(acct);
        await register(acct);
        expect(await devices(acct)).toHaveLength(1);
    });

    test('moves a phone to whoever signed in to it last', async () => {
        const first = await manager('First');
        const second = await manager('Second');
        await register(first);
        await register(second);
        expect(await devices(first)).toEqual([]);
        expect(await devices(second)).toHaveLength(1);
    });

    test('refuses something that is not a token', async () => {
        const acct = await manager('Trevor');
        for (const bad of ['nope', `${TOKEN}/../x`, 12]) {
            expect((await register(acct, bad)).status).toBe(400);
        }
        expect(await devices(acct)).toEqual([]);
    });

    test('a browser subscription still needs its keys', async () => {
        await expect(Account.create({ firstName: 'No', lastName: 'Keys', email: 'nk@example.invalid',
            pushSubscriptions: [{ endpoint: WEB }] })).rejects.toThrow(/p256dh/);
    });

    test('tells the app and the browser about their own channel', async () => {
        const acct = await manager('Trevor');
        delete process.env.APNS_KEY;
        const res = await request(appFor(acct)).get('/users/me/push');
        expect(res.body).toMatchObject({ configured: true, appConfigured: false });
    });
});

describe('sending to the app', () => {
    const appSub = (extra = {}) => Object.assign({ kind: 'apns', endpoint: `apns:${TOKEN}`, userAgent: APP_UA }, extra);
    const webSub = { endpoint: WEB, keys: { p256dh: 'p', auth: 'a' } };

    test('each device goes through its own channel and is logged', async () => {
        const acct = await manager('Trevor', [webSub, appSub()]);
        const out = await push.sendTest(String(acct._id));

        expect(out.sent).toBe(2);
        expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
        expect(requests).toHaveLength(1);
        const row = await PushLog.findOne({ sendId: requests[0].body.sid }).lean();
        expect(row).toMatchObject({ status: 'accepted', statusCode: 200, deviceLabel: 'iPhone · App' });
        expect((await devices(acct))[1].apnsEnv).toBe('production');
    });

    test('three alerts nobody tapped do not make the app look broken', async () => {
        const acct = await manager('Trevor', [appSub()]);
        const subs = await devices(acct);
        const now = Date.now();
        await PushLog.create([1, 2, 3, 4].map(h => ({ kind: 'send', accountId: acct._id, device: delivery.deviceKey(subs[0].endpoint),
            status: 'accepted', at: new Date(now - h * 3600000), expireAt: new Date(now + 1e9),
            receivedAt: h === 4 ? new Date(now) : undefined })));
        expect((await delivery.summarize(acct._id, subs)).devices[0].health.status).toBe('unproven');
    });

    test('remembers the sandbox for an Xcode build', async () => {
        answer = sent => sent.host === apns.HOSTS.sandbox ? { status: 200 } : { status: 400, reason: 'BadDeviceToken' };
        const acct = await manager('Trevor', [appSub()]);
        await push.sendTest(String(acct._id));
        await push.sendTest(String(acct._id));
        expect((await devices(acct))[0].apnsEnv).toBe('sandbox');
        expect(requests).toHaveLength(3);
    });

    test('deletes a dead token', async () => {
        answer = () => ({ status: 410, reason: 'Unregistered' });
        const acct = await manager('Trevor', [webSub, appSub({ apnsEnv: 'production' })]);
        expect(await push.sendTest(String(acct._id))).toEqual({ sent: 1, pruned: 1 });
        expect((await devices(acct)).map(s => s.endpoint)).toEqual([WEB]);
    });

    test('keeps the token when the fault is ours', async () => {
        answer = () => ({ status: 403, reason: 'InvalidProviderToken' });
        const acct = await manager('Trevor', [appSub()]);
        expect(await push.sendTest(String(acct._id))).toEqual({ sent: 0, pruned: 0 });
        expect(await devices(acct)).toHaveLength(1);
        expect((await PushLog.findOne({ kind: 'send' }).lean()).status).toBe('failed');
    });

    test('skips app devices until the APNs key is set', async () => {
        delete process.env.APNS_KEY;
        const acct = await manager('Trevor', [appSub()]);
        expect(await push.sendTest(String(acct._id))).toEqual({ sent: 0, pruned: 0 });
        expect(requests).toEqual([]);
        expect(await PushLog.countDocuments({ kind: 'send' })).toBe(0);
    });
});
