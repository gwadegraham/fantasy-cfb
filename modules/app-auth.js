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
// The app side is served from here too, because the shell loads the live site.
// The shell marks its user agent with APP_MARKER (ios-app/capacitor.config.json)
// and appEntry() sends that web view's /login and /logout to in-app pages:
// the library's own routes redirect to Auth0, which Capacitor opens in Safari.
// public/app-signin.js runs steps 1-4 there.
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
const LOGOUT_URI = 'io.campusclash.app://logout';
const APP_MARKER = 'CampusClashApp';
const SIGNIN_PATH = '/auth/app/signin';
const SIGNOUT_PATH = '/auth/app/signout';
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

const isApp = (req) => String(req.get('user-agent') || '').includes(APP_MARKER);

function signInPage({ signedOut = false } = {}) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#101322">
<title>Sign in - Campus Clash</title>
<link href="https://fonts.googleapis.com/css2?family=Graduate&family=Pacifico&family=Poppins:wght@400;600&display=swap" rel="stylesheet">
<style>
/* Colours are the --cc-* tokens and the wordmark is the navbar's (public/styles.css). */
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column;
       align-items: center; box-sizing: border-box; text-align: center;
       padding: calc(env(safe-area-inset-top, 0px) + 24px) 28px calc(env(safe-area-inset-bottom, 0px) + 24px);
       background: #101322; color: #F4F6FB; font-family: Poppins, -apple-system, sans-serif; }
main { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; }
img { width: min(46vw, 200px); height: auto; aspect-ratio: 660 / 760; margin-bottom: 28px; }
h1 { margin: 0; font-size: 56px; font-weight: 400; line-height: 1; display: grid; justify-items: center; }
.campus { font-family: Graduate, serif; font-size: .62em; letter-spacing: .1em; text-indent: .1em; }
.clash { font-family: Pacifico, cursive; font-size: 1.1em; margin: -.18em 0 0 -.04em; color: #ed5858;
         position: relative; text-shadow: .052em 0 #101322, -.052em 0 #101322, 0 .052em #101322,
         0 -.052em #101322, .037em .037em #101322, -.037em .037em #101322,
         .037em -.037em #101322, -.037em -.037em #101322; }
.tagline { margin: 20px 0 0; max-width: 260px; text-wrap: balance; color: #A4A9C2; font-size: 15px; }
footer { width: 100%; max-width: 360px; display: flex; flex-direction: column; gap: 12px; }
button { font: inherit; font-size: 17px; font-weight: 600; width: 100%; border: 0; border-radius: 14px;
         padding: 15px; background: #ed5858; color: #F4F6FB; }
button:active { transform: scale(.98); }
button:disabled { opacity: .5; }
p { margin: 0; }
#status { min-height: 1.4em; font-size: 14px; }
.hint { color: #A4A9C2; font-size: 13px; }
</style>
</head>
<body${signedOut ? ' data-signed-out' : ''}>
<main>
<img src="/images/app-mark.svg" alt="">
<h1 aria-label="Campus Clash"><span class="campus">CAMPUS</span><span class="clash">Clash</span></h1>
<p class="tagline">Season-long fantasy college football and hoops</p>
</main>
<footer>
<p id="status" role="status"></p>
<button type="button" id="signin">Sign in</button>
<p class="hint">New here? Open your invite link first.</p>
</footer>
<script src="/app-signin.js"></script>
</body>
</html>`;
}

// Mount BEFORE the auth router, which owns /login and /logout.
function appEntry(deps = {}) {
    const clientId = deps.clientId || (() => process.env.AUTH0_NATIVE_CLIENT_ID);
    const targets = { '/login': SIGNIN_PATH, '/logout': SIGNOUT_PATH };
    return (req, res, next) => {
        const target = req.method === 'GET' && Object.hasOwn(targets, req.path) && targets[req.path];
        if (!target || !clientId() || !isApp(req)) return next();
        res.set('Cache-Control', 'no-store');
        res.redirect(target);
    };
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
            scope: SCOPE,
            logoutUrl: issuer() + '/v2/logout?' + new URLSearchParams({
                client_id: clientId(), returnTo: LOGOUT_URI
            })
        });
    });

    app.get(SIGNIN_PATH, configured, (req, res) => {
        res.type('html').send(signInPage());
    });

    // Ends the web view's session here. The system browser keeps its own Auth0
    // session, which the page then clears by opening logoutUrl in the sheet.
    app.get(SIGNOUT_PATH, configured, (req, res) => {
        req.appSession = undefined;
        res.type('html').send(signInPage({ signedOut: true }));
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

module.exports = { mount, appEntry, claimsOf, APP_MARKER, REDIRECT_URI, LOGOUT_URI, BINDER_COOKIE, TTL_MS };
