/**
 * @jest-environment jsdom
 *
 * public/push-alerts.js inside the iOS app: no Web Push there, so the panel
 * registers the phone through the Capacitor push plugin instead.
 */

const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'push-alerts.js'), 'utf8');
const PANEL = `
    <section class="push-alerts" push-alerts>
        <p class="push-status" push-status></p>
        <div class="push-prefs" push-prefs hidden></div>
        <div class="push-actions" push-actions></div>
    </section>`;
const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 CampusClashApp';
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);

let plugin;
let server;
let calls; // [method, body] of every write to /users/me/push

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0)); };
const status = () => document.querySelector('[push-status]').textContent;
const button = label => [...document.querySelectorAll('[push-actions] button')].find(b => b.textContent === label);

function fakePlugin({ token, permission, answer, refuse }) {
    const listeners = {};
    const p = {
        listeners,
        permission,
        addListener: jest.fn((name, fn) => {
            listeners[name] = fn;
            return Promise.resolve({ remove: () => {} });
        }),
        checkPermissions: jest.fn(() => Promise.resolve({ receive: p.permission })),
        requestPermissions: jest.fn(() => { p.permission = answer; return Promise.resolve({ receive: answer }); }),
        register: jest.fn(() => {
            if (refuse) listeners.registrationError({ error: 'no' });
            else listeners.registration({ value: token });
            return Promise.resolve();
        }),
        unregister: jest.fn(() => Promise.resolve())
    };
    return p;
}

async function load({ stored, state = {}, device = {}, openPanel = true, noPlugin = false } = {}) {
    document.body.innerHTML = PANEL;
    Object.defineProperty(window.navigator, 'userAgent', { value: APP_UA, configurable: true });
    if (stored) window.localStorage.setItem('cc_apns_token', stored);
    plugin = fakePlugin(Object.assign({ token: OLD, permission: 'granted', answer: 'granted' }, device));
    window.Capacitor = { Plugins: noPlugin ? {} : { PushNotifications: plugin } };
    server = Object.assign({ configured: false, appConfigured: true, allowed: true, deviceCount: 0, endpoints: [], prefs: {} }, state);
    calls = [];
    window.fetch = jest.fn((url, opts) => {
        const method = (opts && opts.method) || 'GET';
        if (String(url) === '/users/me/push' && method !== 'GET') {
            const body = JSON.parse(opts.body);
            calls.push([method, body]);
            if (method === 'POST') server.endpoints = server.endpoints.concat(`apns:${body.apns.token}`);
            else server.endpoints = body.endpoint ? server.endpoints.filter(e => e !== body.endpoint) : [];
            server.deviceCount = server.endpoints.length;
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(Object.assign({}, server)) });
    });
    // eslint-disable-next-line no-eval
    window.eval(SOURCE);
    if (openPanel) window.PushAlerts.mount(document.querySelector('[push-alerts]'));
    await settle();
}

afterEach(() => { delete window.PushAlerts; delete window.Capacitor; window.localStorage.clear(); });

describe('turning alerts on in the app', () => {
    it('asks for permission, then registers the phone\'s token', async () => {
        await load({ device: { permission: 'prompt', token: OLD.toUpperCase() } });
        button('Turn on alerts').click();
        await settle();

        expect(plugin.requestPermissions).toHaveBeenCalled();
        expect(calls).toEqual([['POST', { apns: { token: OLD } }]]);
        expect(status()).toBe('Alerts are on for this device.');
    });

    it('says where to allow them when iOS refuses', async () => {
        await load({ device: { permission: 'prompt', answer: 'denied' } });
        button('Turn on alerts').click();
        await settle();
        expect(status()).toContain('Settings > Notifications > Campus Clash');
        expect(calls).toEqual([]);
    });

    it('says so when Apple will not register the phone', async () => {
        await load({ device: { refuse: true } });
        button('Turn on alerts').click();
        await settle();
        expect(status()).toBe('Apple did not register this phone. Try again.');
    });

    it('asks an older build to update', async () => {
        await load({ noPlugin: true });
        expect(status()).toBe('Update the Campus Clash app to turn on alerts.');
    });

    it('waits for the server\'s APNs key', async () => {
        await load({ state: { configured: true, appConfigured: false } });
        expect(status()).toBe('Alerts are not configured on the server yet.');
    });

    it('turns off by unregistering and forgetting the token', async () => {
        await load({ stored: OLD, state: { deviceCount: 1, endpoints: [`apns:${OLD}`] } });
        button('Turn off').click();
        await settle();

        expect(plugin.unregister).toHaveBeenCalled();
        expect(calls).toEqual([['DELETE', {}]]);
        expect(window.localStorage.getItem('cc_apns_token')).toBeNull();
    });
});

describe('a new token from Apple', () => {
    const held = { deviceCount: 1, endpoints: [`apns:${OLD}`] };

    it('replaces the old one on page load', async () => {
        await load({ stored: OLD, state: held, device: { token: NEW }, openPanel: false });
        expect(calls).toEqual([
            ['POST', { apns: { token: NEW }, via: 'open' }],
            ['DELETE', { endpoint: `apns:${OLD}` }]
        ]);
    });

    it('is left alone when the token has not changed', async () => {
        await load({ stored: OLD, state: held, openPanel: false });
        expect(calls).toEqual([]);
    });

    it('does not turn alerts back on once the server dropped the device', async () => {
        await load({ stored: OLD, device: { token: NEW }, openPanel: false });
        expect(calls).toEqual([]);
    });

    it('never prompts a phone that has not turned alerts on', async () => {
        await load({ openPanel: false });
        expect(plugin.register).not.toHaveBeenCalled();
        expect(plugin.requestPermissions).not.toHaveBeenCalled();
    });
});

describe('tapping a notification', () => {
    it('tells the server the alert was opened', async () => {
        await load({ openPanel: false });
        const before = global.fetch;
        global.fetch = window.fetch = jest.fn(() => Promise.resolve({ ok: true }));
        plugin.listeners.pushNotificationActionPerformed({ notification: { data: { sid: 'abc' } } });
        plugin.listeners.pushNotificationActionPerformed({ notification: { data: {} } });
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch.mock.calls[0][0]).toBe('/push/receipt');
        expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toEqual({ sid: 'abc', event: 'opened' });
        global.fetch = window.fetch = before;
    });

    it('listens from page load and ignores anything but a path on this site', async () => {
        await load({ openPanel: false });
        const tap = plugin.listeners.pushNotificationActionPerformed;
        expect(tap).toBeDefined();
        // jsdom cannot navigate; a refused target must not even try.
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        ['https://evil.example', '//evil.example', '/\\evil.example', undefined].forEach(url =>
            tap({ notification: { data: { url } } }));
        expect(errors).not.toHaveBeenCalled();
        errors.mockRestore();
    });
});
