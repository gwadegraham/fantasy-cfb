// iOS app sign-in: Auth0 code exchange, one-time handoff, session cookie.
// Runs the real express-openid-connect session middleware, so a change in how
// it stores a session fails here.

const express = require('express');
const request = require('supertest');
const { auth } = require('express-openid-connect');
const { useMongo } = require('./helpers/mongo');
const AppHandoff = require('../models/appHandoff');
const appAuth = require('../modules/app-auth');

const ISSUER = 'https://tenant.example.test';
const CLIENT = 'native-client';

useMongo();

const idToken = (claims = {}) => {
    const body = {
        iss: ISSUER + '/', aud: CLIENT, sub: 'google-oauth2|1', sid: 's1',
        exp: Math.floor(Date.now() / 1000) + 3600, email: 'a@example.test', ...claims
    };
    const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${part({ alg: 'RS256' })}.${part(body)}.sig`;
};

const auth0Says = (status, body) => jest.fn(async () => ({
    ok: status < 300, status, json: async () => body
}));

function build({ fetch = auth0Says(200, { id_token: idToken() }), clientId = CLIENT } = {}) {
    const app = express();
    app.use(auth({
        authRequired: false, secret: 'x'.repeat(40), baseURL: 'http://localhost:3000',
        clientID: 'web-client', issuerBaseURL: ISSUER
    }));
    appAuth.mount(app, {
        fetch, clientId: () => clientId,
        issuer: () => ISSUER + '/', baseURL: () => 'http://localhost:3000'
    });
    app.get('/whoami', (req, res) => res.json(req.oidc.user || null));
    return app;
}

const exchange = (agent, body = { code: 'abc', codeVerifier: 'verifier' }) =>
    agent.post('/auth/app/exchange').send(body);

beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('config', () => {
    test('gives the app what it needs for the authorize URL', async () => {
        const res = await request(build()).get('/auth/app/config');
        expect(res.body).toEqual({
            authorizeUrl: ISSUER + '/authorize', clientId: CLIENT,
            redirectUri: 'io.campusclash.app://callback', scope: 'openid profile email',
            logoutUrl: ISSUER + '/v2/logout?client_id=native-client&returnTo=io.campusclash.app%3A%2F%2Flogout'
        });
    });

    test('every endpoint is 404 without a native client id', async () => {
        const app = build({ clientId: '' });
        expect((await request(app).get('/auth/app/config')).status).toBe(404);
        expect((await exchange(request(app))).status).toBe(404);
        expect((await request(app).get('/auth/handoff?code=x')).status).toBe(404);
    });
});

describe('sign-in', () => {
    test('exchange then handoff leaves the web view signed in', async () => {
        const fetch = auth0Says(200, { id_token: idToken() });
        const agent = request.agent(build({ fetch }));

        const res = await exchange(agent);
        expect(res.status).toBe(200);
        const [url, options] = fetch.mock.calls[0];
        expect(url).toBe(ISSUER + '/oauth/token');
        expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({
            grant_type: 'authorization_code', client_id: CLIENT, code: 'abc',
            code_verifier: 'verifier', redirect_uri: 'io.campusclash.app://callback'
        });

        const handoff = await agent.get(res.body.handoffUrl);
        expect(handoff.headers.location).toBe('/standings');
        expect((await agent.get('/whoami')).body).toMatchObject({
            sub: 'google-oauth2|1', email: 'a@example.test'
        });
        expect(await AppHandoff.countDocuments()).toBe(0);
    });

    test('a second sign-in replaces the first', async () => {
        const fetch = jest.fn()
            .mockImplementationOnce(auth0Says(200, { id_token: idToken() }))
            .mockImplementationOnce(auth0Says(200, { id_token: idToken({ sub: 'apple|2' }) }));
        const agent = request.agent(build({ fetch }));
        await agent.get((await exchange(agent)).body.handoffUrl);
        await agent.get((await exchange(agent)).body.handoffUrl);
        expect((await agent.get('/whoami')).body.sub).toBe('apple|2');
    });

    test('the stored code and cookie value are hashed', async () => {
        const res = await exchange(request(build()));
        const code = res.body.handoffUrl.split('code=')[1];
        const row = await AppHandoff.findOne().lean();
        expect(row.codeHash).not.toBe(code);
        expect(res.headers['set-cookie'].join()).not.toContain(row.binderHash);
    });
});

describe('handoff refusals', () => {
    const signedOut = async (agent, url) => {
        const res = await agent.get(url);
        expect(res.headers.location).toBe('/');
        expect((await agent.get('/whoami')).body).toBeNull();
    };

    test('a link opened without the cookie does nothing and spends nothing', async () => {
        const app = build();
        const owner = request.agent(app);
        const { handoffUrl } = (await exchange(owner)).body;
        await signedOut(request.agent(app), handoffUrl);
        expect((await owner.get(handoffUrl)).headers.location).toBe('/standings');
    });

    test('a code works once', async () => {
        const app = build();
        const res = await exchange(request(app));
        const cookie = res.headers['set-cookie'][0].split(';')[0];
        const use = () => request(app).get(res.body.handoffUrl).set('Cookie', cookie);
        expect((await use()).headers.location).toBe('/standings');
        expect((await use()).headers.location).toBe('/');
    });

    test('an expired code is refused', async () => {
        const agent = request.agent(build());
        const { handoffUrl } = (await exchange(agent)).body;
        await AppHandoff.updateMany({}, { expireAt: new Date(Date.now() - 1000) });
        await signedOut(agent, handoffUrl);
    });

    test('no code at all', async () => {
        await signedOut(request.agent(build()), '/auth/handoff');
    });
});

describe('exchange refusals', () => {
    test('missing fields, and a form post, never reach Auth0', async () => {
        const fetch = auth0Says(200, {});
        const app = build({ fetch });
        expect((await exchange(request(app), { code: 'abc' })).status).toBe(400);
        const form = await request(app).post('/auth/app/exchange').type('form')
            .send('code=abc&codeVerifier=v');
        expect(form.status).toBe(400);
        expect(fetch).not.toHaveBeenCalled();
    });

    test.each([
        ['Auth0 rejects the code', 403, { error: 'invalid_grant' }],
        ['no ID token', 200, {}],
        ['wrong audience', 200, { id_token: idToken({ aud: 'web-client' }) }],
        ['wrong issuer', 200, { id_token: idToken({ iss: 'https://evil.test/' }) }],
        ['expired token', 200, { id_token: idToken({ exp: 1 }) }],
        ['no subject', 200, { id_token: idToken({ sub: undefined }) }]
    ])('%s', async (name, status, body) => {
        const res = await exchange(request(build({ fetch: auth0Says(status, body) })));
        expect(res.status).toBe(401);
        expect(await AppHandoff.countDocuments()).toBe(0);
    });

    test('Auth0 unreachable is a 502', async () => {
        const fetch = jest.fn(async () => { throw new Error('timeout'); });
        expect((await exchange(request(build({ fetch })))).status).toBe(502);
    });
});

describe('the pages the app web view gets', () => {
    const APP_UA = 'Mozilla/5.0 (iPhone) Mobile/15E148 ' + appAuth.APP_MARKER;

    // server.js order: entry, auth router, then the routes.
    function site({ clientId = CLIENT } = {}) {
        const app = express();
        app.use(appAuth.appEntry({ clientId: () => clientId }));
        app.use(auth({
            authRequired: false, secret: 'x'.repeat(32), baseURL: 'http://localhost',
            clientID: 'web-client', issuerBaseURL: ISSUER
        }));
        appAuth.mount(app, {
            clientId: () => clientId, issuer: () => ISSUER, baseURL: () => 'http://localhost',
            fetch: auth0Says(200, { id_token: idToken() })
        });
        app.get('/whoami', (req, res) => res.json(req.appSession.id_token ? { in: true } : { in: false }));
        return app;
    }

    test.each([['/login', '/auth/app/signin'], ['/logout', '/auth/app/signout']])(
        'the app is sent from %s to %s', async (from, to) => {
            const res = await request(site()).get(from).set('User-Agent', APP_UA);
            expect(res.headers.location).toBe(to);
        });

    test('browsers, and deployments without app sign-in, keep /login and /logout', () => {
        const run = (ua, clientId) => {
            const res = { set: jest.fn(), redirect: jest.fn() };
            const next = jest.fn();
            appAuth.appEntry({ clientId: () => clientId })(
                { method: 'GET', path: '/login', get: () => ua }, res, next);
            return next.mock.calls.length;
        };
        expect(run('Mozilla/5.0 Safari', CLIENT)).toBe(1);
        expect(run(undefined, CLIENT)).toBe(1);
        expect(run(APP_UA, '')).toBe(1);
        expect(run(APP_UA, CLIENT)).toBe(0);
    });

    test('the sign-in page loads the app script and does not sign anyone out', async () => {
        const res = await request(site()).get('/auth/app/signin');
        expect(res.text).toContain('<script src="/app-signin.js">');
        expect(res.text).not.toContain('data-signed-out');
    });

    test('signing out ends the web view session', async () => {
        const agent = request.agent(site());
        await agent.get((await exchange(agent)).body.handoffUrl);
        expect((await agent.get('/whoami')).body).toEqual({ in: true });

        const res = await agent.get('/auth/app/signout');
        expect(res.text).toContain('data-signed-out');
        expect((await agent.get('/whoami')).body).toEqual({ in: false });
    });
});
