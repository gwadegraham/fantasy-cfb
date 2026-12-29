/**
 * @jest-environment jsdom
 */
// public/app-signin.js: the iOS app's sign-in page, with the Capacitor plugins
// and the server faked.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { TextEncoder } = require('util');

const SCRIPT = fs.readFileSync(path.join(__dirname, '../public/app-signin.js'), 'utf8');
const CONFIG = {
    authorizeUrl: 'https://tenant.example.test/authorize', clientId: 'native-client',
    redirectUri: 'io.campusclash.app://callback', scope: 'openid profile email',
    logoutUrl: 'https://tenant.example.test/v2/logout?client_id=native-client'
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const answer = (body, ok = true) => ({ ok, status: ok ? 200 : 401, json: async () => body });

let listeners, browser, fetch, location, timers, storage;

function load({ signedOut = false, plugins = true, exchange = answer({ handoffUrl: '/auth/handoff?code=h' }) } = {}) {
    document.body.innerHTML = '<button id="signin"></button><p id="status"></p>';
    document.body.toggleAttribute('data-signed-out', signedOut);
    listeners = {};
    timers = [];
    const on = (name, fn) => { listeners[name] = fn; };
    browser = { open: jest.fn(async () => {}), close: jest.fn(async () => {}), addListener: on };
    fetch = jest.fn(async (url) => (url === '/auth/app/config' ? answer(CONFIG) : exchange));
    location = { replace: jest.fn() };
    const win = {
        location,
        setTimeout: (fn) => timers.push(fn),
        sessionStorage: { getItem: (k) => storage[k] || null, setItem: (k, v) => { storage[k] = v; } },
        Capacitor: plugins ? { Plugins: { Browser: browser, App: { addListener: on } } } : undefined
    };
    const webcrypto = {
        getRandomValues: (a) => crypto.webcrypto.getRandomValues(a),
        subtle: { digest: async (_, data) => crypto.createHash('sha256').update(data).digest() }
    };
    new Function('window', 'document', 'fetch', 'crypto', 'TextEncoder', SCRIPT)(
        win, document, fetch, webcrypto, TextEncoder);
}

const button = () => document.getElementById('signin');
const status = () => document.getElementById('status').textContent;

async function start() {
    button().click();
    await flush();
    return new URL(browser.open.mock.calls[0][0].url).searchParams;
}

// Lets the page's own delayed opening happen.
async function wait() {
    timers.splice(0).forEach((fn) => fn());
    await flush();
}

beforeEach(() => { storage = {}; });

async function comeBack(query) {
    await listeners.appUrlOpen({ url: CONFIG.redirectUri + '?' + new URLSearchParams(query) });
}

test('opens Auth0 in the sheet, then exchanges the code and follows the handoff', async () => {
    load();
    const sent = await start();
    expect(sent.get('client_id')).toBe('native-client');
    expect(sent.get('redirect_uri')).toBe(CONFIG.redirectUri);
    expect(sent.get('code_challenge_method')).toBe('S256');

    await comeBack({ code: 'abc', state: sent.get('state') });
    expect(browser.close).toHaveBeenCalled();
    const body = JSON.parse(fetch.mock.calls[1][1].body);
    expect(body.code).toBe('abc');
    // The verifier sent to the server matches the challenge sent to Auth0.
    expect(crypto.createHash('sha256').update(body.codeVerifier).digest('base64url'))
        .toBe(sent.get('code_challenge'));
    expect(location.replace).toHaveBeenCalledWith('/auth/handoff?code=h');
});

test('ignores a callback that is not from this attempt', async () => {
    load();
    await comeBack({ code: 'abc', state: 'x' });
    await start();
    await comeBack({ code: 'abc', state: 'someone-elses' });
    await listeners.appUrlOpen({ url: 'io.campusclash.app://other' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(location.replace).not.toHaveBeenCalled();
});

test('shows why Auth0 refused, and lets the person retry', async () => {
    load();
    const sent = await start();
    await comeBack({ error: 'access_denied', error_description: 'Invite only.', state: sent.get('state') });
    expect(status()).toBe('Invite only.');
    expect(button().disabled).toBe(false);
});

test('shows the server message when the exchange is refused', async () => {
    load({ exchange: answer({ message: 'Sign-in failed. Try again.' }, false) });
    const sent = await start();
    await comeBack({ code: 'abc', state: sent.get('state') });
    expect(status()).toBe('Sign-in failed. Try again.');
    expect(location.replace).not.toHaveBeenCalled();
});

test('closing the sheet by hand re-enables the button', async () => {
    load();
    await start();
    expect(button().disabled).toBe(true);
    listeners.browserFinished();
    expect(button().disabled).toBe(false);
});

test('after sign-out it clears the Auth0 session and closes the sheet on return', async () => {
    load({ signedOut: true });
    await flush();
    expect(browser.open).toHaveBeenCalledWith({ url: CONFIG.logoutUrl });
    await listeners.appUrlOpen({ url: 'io.campusclash.app://logout' });
    expect(browser.close).toHaveBeenCalled();
});

test('opens the sheet by itself, once per launch', async () => {
    load();
    await wait();
    expect(browser.open.mock.calls[0][0].url).toContain(CONFIG.authorizeUrl);

    load(); // e.g. sent back here after a refused sign-in
    await wait();
    expect(browser.open).not.toHaveBeenCalled();
});

test('does not open a second sheet if the button was tapped first', async () => {
    load();
    await start();
    listeners.browserFinished();
    await wait();
    expect(browser.open).toHaveBeenCalledTimes(1);
});

test('does not open the login sheet after sign-out', async () => {
    load({ signedOut: true });
    await wait();
    expect(browser.open).toHaveBeenCalledTimes(1);
    expect(browser.open).toHaveBeenCalledWith({ url: CONFIG.logoutUrl });
});

test('a build without the plugins says to update', () => {
    load({ plugins: false });
    expect(button().disabled).toBe(true);
    expect(status()).toBe('Update the app to sign in.');
});
