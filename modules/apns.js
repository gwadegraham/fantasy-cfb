// Apple Push Notification service sender, for the iOS app. Web Push does not
// work inside its web view (docs/ios-app-handoff.md, "Push (step 5)"), so those
// devices are sent to here and every browser still goes through web-push.
//
// Token auth: one .p8 key signs a short-lived JWT, sent over HTTP/2.
//
// A device token belongs to ONE of Apple's two environments — sandbox for a
// build run from Xcode, production for TestFlight and the App Store — and
// nothing in the token says which. A send to the wrong one answers
// BadDeviceToken, so the other is tried before the token is called dead.

const http2 = require('http2');
const crypto = require('crypto');

const HOSTS = {
    production: 'https://api.push.apple.com',
    sandbox: 'https://api.sandbox.push.apple.com'
};
// Apple refuses a provider token older than 60 minutes, and refuses a new one
// more often than every 20.
const TOKEN_LIFE_MS = 50 * 60 * 1000;
const IDLE_MS = 10 * 1000;
const REQUEST_MS = 10 * 1000;
// How long Apple keeps trying a phone that is offline, unless the alert says.
const EXPIRY_SECONDS = 24 * 60 * 60;

function config() {
    return {
        // Heroku keeps real newlines; a one-line .env entry writes them as \n.
        key: (process.env.APNS_KEY || '').replace(/\\n/g, '\n'),
        keyId: process.env.APNS_KEY_ID || '',
        teamId: process.env.APNS_TEAM_ID || '',
        bundleId: process.env.APNS_BUNDLE_ID || 'io.campusclash.app'
    };
}

function isConfigured() {
    const c = config();
    return !!(c.key && c.keyId && c.teamId);
}

const base64url = value => Buffer.from(value).toString('base64url');

let cached = null; // { jwt, at, keyId }
function providerToken(nowMs = Date.now()) {
    const c = config();
    if (cached && cached.keyId === c.keyId && nowMs - cached.at < TOKEN_LIFE_MS) return cached.jwt;
    const unsigned = `${base64url(JSON.stringify({ alg: 'ES256', kid: c.keyId }))}.`
        + base64url(JSON.stringify({ iss: c.teamId, iat: Math.floor(nowMs / 1000) }));
    const signature = crypto.sign('sha256', Buffer.from(unsigned), { key: c.key, dsaEncoding: 'ieee-p1363' });
    cached = { jwt: `${unsigned}.${signature.toString('base64url')}`, at: nowMs, keyId: c.keyId };
    return cached.jwt;
}

// One connection per environment, reused while busy. Closed when idle, so a
// one-off scheduled job that sent an alert can still exit.
const sessions = new Map();
function sessionFor(env) {
    const open = sessions.get(env);
    if (open && !open.closed && !open.destroyed) return open;
    const session = http2.connect(HOSTS[env]);
    const forget = () => { if (sessions.get(env) === session) sessions.delete(env); };
    session.on('error', forget);
    session.on('close', forget);
    session.on('goaway', forget);
    session.setTimeout(IDLE_MS, () => { forget(); session.close(); });
    sessions.set(env, session);
    return session;
}

// The same payload public/sw.js takes, in Apple's shape. `tag` collapses
// same-game alerts, as it does on the web.
//
// `mutable-content` hands the alert to the app's NotificationService extension
// before it shows, which draws `card` (modules/alert-card.js) as its picture. A
// build without the extension shows the text alone.
function requestBody(payload) {
    return Object.assign({
        aps: {
            alert: { title: payload.title || 'Campus Clash', body: payload.body || '' },
            sound: 'default',
            'thread-id': payload.tag || 'campus-clash',
            ...(payload.card ? { 'mutable-content': 1 } : {})
        },
        url: payload.url || '/standings',
        type: payload.type || null,
        sid: payload.sid || null
    }, payload.card ? { card: payload.card } : {});
}

// One POST to one environment. Resolves { statusCode, reason }; rejects only
// when there was no answer at all.
function post(env, token, payload, ttl) {
    return new Promise((resolve, reject) => {
        const headers = {
            ':method': 'POST',
            ':path': `/3/device/${token}`,
            authorization: `bearer ${providerToken()}`,
            'apns-topic': config().bundleId,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-expiration': String(Math.floor(Date.now() / 1000) + (ttl || EXPIRY_SECONDS))
        };
        if (payload.tag) headers['apns-collapse-id'] = String(payload.tag).slice(0, 64);

        const req = sessionFor(env).request(headers);
        let statusCode;
        let text = '';
        req.setEncoding('utf8');
        req.setTimeout(REQUEST_MS, () => { req.close(); reject(new Error('APNs request timed out')); });
        req.on('response', h => { statusCode = h[':status']; });
        req.on('data', chunk => { text += chunk; });
        req.on('error', reject);
        req.on('end', () => {
            let reason = null;
            try { reason = text ? JSON.parse(text).reason : null; } catch (e) { reason = text; }
            resolve({ statusCode, reason });
        });
        req.end(JSON.stringify(requestBody(payload)));
    });
}

// Sends one alert to one device. `env` is the environment that last worked for
// it; `ttl` is how many seconds it stays worth delivering. Resolves { statusCode, env }. Rejects with an Error carrying statusCode,
// and `gone: true` when the token is dead and should be deleted — never for a
// fault on our side (bad key, wrong bundle id), which would empty the list.
async function send(token, payload, { env, ttl } = {}) {
    const preferred = HOSTS[env] ? env : (process.env.APNS_ENV === 'sandbox' ? 'sandbox' : 'production');
    const order = [preferred, preferred === 'production' ? 'sandbox' : 'production'];

    let answer;
    for (const target of order) {
        answer = await post(target, token, payload, ttl);
        if (answer.statusCode === 200) return { statusCode: 200, env: target };
        if (answer.reason !== 'BadDeviceToken') break;
    }
    if (answer.reason === 'ExpiredProviderToken') cached = null;

    const err = new Error(`APNs ${answer.statusCode}: ${answer.reason}`);
    err.statusCode = answer.statusCode;
    err.gone = answer.statusCode === 410 || answer.reason === 'BadDeviceToken';
    throw err;
}

// Test seam: forget the cached token and connections.
function _reset() {
    cached = null;
    sessions.clear();
}

module.exports = { isConfigured, send, providerToken, requestBody, HOSTS, _reset };
