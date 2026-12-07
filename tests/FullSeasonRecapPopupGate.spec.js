/**
 * @jest-environment jsdom
 *
 * The page-load popups in public/weekly-recap.js once the whole-season
 * Season Recap is out (late January, after the national championship). It
 * outranks the Regular Season Recap and the weekly popup: when it is shown
 * or was seen, neither of them pops, and showing it marks the Regular Season
 * Recap seen so the two never both appear.
 */
const fs = require('fs');
const path = require('path');

const RECAP = fs.readFileSync(path.join(__dirname, '..', 'public', 'weekly-recap.js'), 'utf8');
const LEAGUE = 'graham-league';
const JAN_TUESDAY = new Date('2027-01-26T15:00:00');

let onReady = null;
function load() {
    document.body.innerHTML = '';
    delete window.ccRecap;
    window.ccLeague = { sport: () => 'football', sportOf: () => 'football' };
    if (onReady) document.removeEventListener('DOMContentLoaded', onReady);
    const add = document.addEventListener;
    document.addEventListener = function (type, fn, o) { if (type === 'DOMContentLoaded') onReady = fn; return add.call(this, type, fn, o); };
    try { new Function(RECAP)(); } finally { document.addEventListener = add; }
}

// Each route answers its own story; `full` and `regular` say which are ready.
function stubFetch({ full, regular }) {
    global.fetch = jest.fn((url) => {
        const u = String(url);
        let body;
        if (u.includes('/full-season-recap/')) {
            body = { league: LEAGUE, season: 2026, ready: full, slides: full ? [{ id: 'hook', kicker: 'Season Recap', title: '2026 season', big: '200' }] : [] };
        } else if (u.includes('/season-recap/')) {
            body = { league: LEAGUE, season: 2026, ready: regular, slides: regular ? [{ id: 'hook', kicker: 'Regular Season Recap', title: '2026 regular season', big: '150' }] : [] };
        } else {
            body = { league: LEAGUE, season: 2026, recaps: [{ week: 17, effWeek: 17, label: 'Postseason', score: 0, narrative: 'Bowls.', slides: [{ id: 'hook', kicker: 'Weekly Recap', title: 'Postseason' }] }] };
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    });
}

const asked = (part) => global.fetch.mock.calls.filter(c => String(c[0]).includes(part)).length;
const kicker = () => (document.querySelector('.recap-slide-kicker') || {}).textContent || null;

beforeEach(() => {
    jest.useFakeTimers({ now: JAN_TUESDAY, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    localStorage.clear();
    window.history.replaceState({}, '', '/standings');
    load();
});
afterEach(() => { jest.useRealTimers(); window.ccRecap.closePopup(); });

describe('gating helpers', () => {
    test('January and February only', () => {
        const { isFullSeasonRecapWindow } = window.ccRecap;
        expect(isFullSeasonRecapWindow(new Date('2027-01-26T12:00:00'))).toBe(true);
        expect(isFullSeasonRecapWindow(new Date('2027-02-20T12:00:00'))).toBe(true);
        expect(isFullSeasonRecapWindow(new Date('2027-03-01T12:00:00'))).toBe(false);
        expect(isFullSeasonRecapWindow(new Date('2026-12-28T12:00:00'))).toBe(false);
    });
    test('Jan/Feb belong to the season that kicked off the August before', () => {
        const { finalSeasonOf } = window.ccRecap;
        expect(finalSeasonOf(new Date('2027-01-26T12:00:00'))).toBe(2026);
        expect(finalSeasonOf(new Date('2027-02-28T12:00:00'))).toBe(2026);
        expect(finalSeasonOf(new Date('2026-09-01T12:00:00'))).toBe(2026);
    });
});

describe('maybeShowFullSeasonPopup', () => {
    test('ready and unseen: shows it, and marks both season stories seen', async () => {
        stubFetch({ full: true, regular: true });
        await expect(window.ccRecap.maybeShowFullSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(true);
        expect(kicker()).toBe('Season Recap');
        expect(localStorage.getItem(window.ccRecap.fullSeasonSeenKeyFor(LEAGUE))).toBe('2026');
        expect(localStorage.getItem(window.ccRecap.seasonSeenKeyFor(LEAGUE))).toBe('2026');
    });

    test('already seen: says it is out without asking the server', async () => {
        localStorage.setItem(window.ccRecap.fullSeasonSeenKeyFor(LEAGUE), '2026');
        stubFetch({ full: true, regular: true });
        await expect(window.ccRecap.maybeShowFullSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(true);
        expect(asked('/full-season-recap/')).toBe(0);
    });

    test('not ready (no champion yet): not out, and nothing burned', async () => {
        stubFetch({ full: false, regular: true });
        await expect(window.ccRecap.maybeShowFullSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(false);
        expect(localStorage.getItem(window.ccRecap.fullSeasonSeenKeyFor(LEAGUE))).toBeNull();
    });

    test('outside its window it does not ask', async () => {
        jest.setSystemTime(new Date('2026-12-28T15:00:00'));
        stubFetch({ full: true, regular: true });
        await expect(window.ccRecap.maybeShowFullSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(false);
        expect(asked('/full-season-recap/')).toBe(0);
    });

    test('never on a basketball league', async () => {
        stubFetch({ full: true, regular: true });
        await expect(window.ccRecap.maybeShowFullSeasonPopup({ league: 'hoops', sport: 'basketball', userId: 'u1' })).resolves.toBe(false);
        expect(asked('/full-season-recap/')).toBe(0);
    });

    test('forced: shows a past season and burns no key', async () => {
        jest.setSystemTime(new Date('2026-12-07T15:00:00'));
        stubFetch({ full: true, regular: true });
        await window.ccRecap.maybeShowFullSeasonPopup({ league: LEAGUE, userId: 'u1', force: true, season: '2025' });
        expect(global.fetch.mock.calls[0][0]).toContain('/full-season-recap/graham-league/2025/u1');
        expect(kicker()).toBe('Season Recap');
        expect(localStorage.getItem(window.ccRecap.fullSeasonSeenKeyFor(LEAGUE))).toBeNull();
    });
});

describe('on page load', () => {
    async function pageLoad(search) {
        window.history.replaceState({}, '', '/standings' + (search || ''));
        window.userState = { user_metadata: { metadata: { userId: 'u1', league: 'gg' } } };
        window.ccLeague.code = () => LEAGUE;
        document.dispatchEvent(new Event('DOMContentLoaded'));
        for (let i = 0; i < 80; i++) await Promise.resolve();
    }

    test('Season Recap ready: it shows, and neither other story is asked for', async () => {
        stubFetch({ full: true, regular: true });
        await pageLoad();
        expect(kicker()).toBe('Season Recap');
        expect(asked('/standings/season-recap/')).toBe(0);
        expect(asked('/standings/recap/')).toBe(0);
    });

    test('Season Recap not ready: falls through to the Regular Season Recap', async () => {
        stubFetch({ full: false, regular: true });
        await pageLoad();
        expect(kicker()).toBe('Regular Season Recap');
    });

    test('?seasonRecap=2025 forces only the Regular Season Recap', async () => {
        stubFetch({ full: true, regular: true });
        await pageLoad('?seasonRecap=2025');
        expect(asked('/full-season-recap/')).toBe(0);
        expect(kicker()).toBe('Regular Season Recap');
    });

    test('?fullSeasonRecap=2025 forces the Season Recap for that season', async () => {
        jest.setSystemTime(new Date('2026-12-07T15:00:00'));
        stubFetch({ full: true, regular: true });
        await pageLoad('?fullSeasonRecap=2025');
        expect(global.fetch.mock.calls[0][0]).toContain('/full-season-recap/graham-league/2025/u1');
        expect(kicker()).toBe('Season Recap');
    });
});
