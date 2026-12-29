// Sign-in for the iOS app (docs/ios-app-handoff.md, step 4).
//
// Google refuses OAuth inside an embedded web view, so the app signs in through
// the system browser sheet, which shares no cookies with the web view. The
// web view moves the result across:
//
//   1. GET  /auth/app/config    what to build the Auth0 authorize URL from
//   2. (system browser)         Auth0 redirects to REDIRECT_URI with a code
//   3. POST /auth/app/exchange  { code, codeVerifier } -> { handoffUrl }
//   4. GET  handoffUrl          sets the normal express-openid-connect session
//
// The exchange uses the Auth0 NATIVE application: a public client, so PKCE
// stands in for a secret. The handoff code is single-use, lasts a minute, and
// only works alongside the cookie the exchange set, so a handoff link sent to
// someone else cannot sign them in to the sender's account.

const crypto = require('crypto');
const express = require('express');
const AppHandoff = require('../models/appHandoff');
const { getCookie } = require('./invite-bind');

const REDIRECT_URI = 'io.campusclash.app://callback';
const SCOPE = 'openid profile email';
const BINDER_COOKIE = 'cc_handoff';
const HANDOFF_PATH = '/auth/handoff';
const TTL_MS = 60 * 1000;
const MAX_INPUT = 2048;

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const random = () => crypto.randomBytes(32).toString('base64url');
const isInput = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_INPUT;

// The ID token arrives straight from Auth0's token endpoint over TLS, which
// OpenID Connect Core 3.1.3.7 accepts in place of checking the signature. The
// claims are still checked, so a misconfigured tenant or client fails here
// rather than becoming a session.
function claimsOf(idToken, { issuer, clientId, now = Date.now() }) {
    let claims;
    try {
        claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString());
    } catch (e) {
        return null;
    }
    if (!claims || !claims.sub) return null;
    if (claims.iss !== issuer + '/') return null;
    if (![].concat(claims.aud).includes(clientId)) return null;
    if (!claims.exp || claims.exp * 1000 <= now) return null;
    return claims;
}

// deps are for tests; production reads the environment.
function mount(app, deps = {}) {
    const clientId = deps.clientId || (() => process.env.AUTH0_NATIVE_CLIENT_ID);
    const issuer = () => String((deps.issuer || (() => process.env.ISSUER_BASE_URL))() || '').replace(/\/+$/, '');
    const secure = () => String((deps.baseURL || (() => process.env.URL))() || '').startsWith('https:');
    const fetchFn = deps.fetch || ((...args) => fetch(...args));

    const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax', secure: secure(), path: HANDOFF_PATH });

    // Unset client id = the feature does not exist on this deployment.
    const configured = (req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (!clientId() || !issuer()) return res.status(404).json({ message: 'App sign-in is not set up.' });
        next();
    };

    app.get('/auth/app/config', configured, (req, res) => {
        res.json({
            authorizeUrl: issuer() + '/authorize',
            clientId: clientId(),
            redirectUri: REDIRECT_URI,
            scope: SCOPE
        });
    });

    app.post('/auth/app/exchange', configured, express.json(), async (req, res) => {
        try {
            // JSON only: another site cannot send it cross-origin without a
            // preflight, which this route never grants.
            const { code, codeVerifier } = (req.is('application/json') && req.body) || {};
            if (!isInput(code) || !isInput(codeVerifier)) {
                return res.status(400).json({ message: 'code and codeVerifier are required.' });
            }

            const response = await fetchFn(issuer() + '/oauth/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'authorization_code',
                    client_id: clientId(),
                    code,
                    code_verifier: codeVerifier,
                    redirect_uri: REDIRECT_URI
                }).toString(),
                signal: AbortSignal.timeout(10000)
            });
            const tokens = await response.json().catch(() => ({}));
            if (!response.ok || !claimsOf(tokens.id_token, { issuer: issuer(), clientId: clientId() })) {
                console.warn('[app-auth] exchange refused:', response.status, tokens.error || 'bad-id-token');
                return res.status(401).json({ message: 'Sign-in failed. Try again.' });
            }

            const handoff = random();
            const binder = random();
            await AppHandoff.create({
                codeHash: hash(handoff),
                binderHash: hash(binder),
                idToken: tokens.id_token,
                expireAt: new Date(Date.now() + TTL_MS)
            });
            res.cookie(BINDER_COOKIE, binder, { ...cookieOptions(), maxAge: TTL_MS });
            res.json({ handoffUrl: HANDOFF_PATH + '?code=' + handoff });
        } catch (err) {
            console.error('[app-auth] exchange error:', err && err.message);
            res.status(502).json({ message: 'Sign-in failed. Try again.' });
        }
    });

    app.get(HANDOFF_PATH, configured, async (req, res, next) => {
        try {
            res.set('Referrer-Policy', 'no-referrer');
            const code = req.query.code;
            const binder = getCookie(req, BINDER_COOKIE);
            // Both in the filter, so a request without the cookie cannot spend
            // the code. expireAt too: Mongo's TTL sweep runs up to a minute late.
            const row = isInput(code) && binder
                ? await AppHandoff.findOneAndDelete({
                    codeHash: hash(code), binderHash: hash(binder), expireAt: { $gt: new Date() }
                })
                : null;
            res.clearCookie(BINDER_COOKIE, cookieOptions());
            const claims = row && claimsOf(row.idToken, { issuer: issuer(), clientId: clientId() });
            // Back to the site root, which the app treats as signed out.
            if (!claims) return res.redirect('/');

            // express-openid-connect forbids reassigning the session object but
            // not filling it. Emptied first so nothing of a previous login stays.
            const session = req.appSession;
            Object.keys(session).forEach((key) => delete session[key]);
            Object.assign(session, { id_token: row.idToken, token_type: 'Bearer', sid: claims.sid });
            res.redirect('/standings');
        } catch (err) {
            next(err);
        }
    });
}

module.exports = { mount, claimsOf, REDIRECT_URI, BINDER_COOKIE, TTL_MS };
