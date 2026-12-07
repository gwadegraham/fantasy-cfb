/**
 * @jest-environment jsdom
 *
 * The page-load popups in public/weekly-recap.js once the Regular Season
 * Recap is out. Football's weekly recaps end where it begins: after it has
 * been seen, no weekly popup — not for conference championship week, not for
 * the bowls (Dec 2026). The weekly popup still runs before it is ready.
 */
const fs = require('fs');
const path = require('path');

const RECAP = fs.readFileSync(path.join(__dirname, '..', 'public', 'weekly-recap.js'), 'utf8');
const LEAGUE = 'graham-league';
const DEC_MONDAY = new Date('2026-12-07T15:00:00');

// Each load registers a DOMContentLoaded handler; drop the previous test's so
// one page load runs exactly one.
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

// The season-recap route answers `seasonReady`; the weekly route one week.
function stubFetch(seasonReady) {
    global.fetch = jest.fn((url) => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).includes('/season-recap/')
            ? { league: LEAGUE, season: 2026, ready: seasonReady, slides: seasonReady ? [{ id: 'hook', kicker: 'Regular Season Recap', title: '2026 regular season', big: '100' }] : [] }
            : { league: LEAGUE, season: 2026, recaps: [{ week: 14, effWeek: 14, label: 'Week 14', score: 0, narrative: 'Quiet.', slides: [{ id: 'hook', kicker: 'Weekly Recap', title: 'Week 14' }] }] })
    }));
}

const asked = (part) => global.fetch.mock.calls.filter(c => String(c[0]).includes(part)).length;
const kicker = () => (document.querySelector('.recap-slide-kicker') || {}).textContent || null;

beforeEach(() => {
    jest.useFakeTimers({ now: DEC_MONDAY, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    localStorage.clear();
    load();
});
afterEach(() => { jest.useRealTimers(); window.ccRecap.closePopup(); });

test('already seen this season: says it is out without asking the server', async () => {
    localStorage.setItem(window.ccRecap.seasonSeenKeyFor(LEAGUE), '2026');
    stubFetch(true);
    await expect(window.ccRecap.maybeShowSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(true);
    expect(asked('/season-recap/')).toBe(0);
});

test('ready and unseen: shows the season recap, and says it is out', async () => {
    stubFetch(true);
    await expect(window.ccRecap.maybeShowSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(true);
    expect(kicker()).toBe('Regular Season Recap');
});

test('not ready yet: not out, so the weekly popup still runs', async () => {
    stubFetch(false);
    await expect(window.ccRecap.maybeShowSeasonPopup({ league: LEAGUE, userId: 'u1' })).resolves.toBe(false);
});

// The page-load wiring: DOMContentLoaded runs the season gate first and the
// weekly popup only when the season recap is not out.
describe('on page load', () => {
    async function pageLoad() {
        window.userState = { user_metadata: { metadata: { userId: 'u1', league: 'gg' } } };
        window.ccLeague.code = () => LEAGUE;
        document.dispatchEvent(new Event('DOMContentLoaded'));
        for (let i = 0; i < 50; i++) await Promise.resolve();
    }

    test('after the season recap was seen, no weekly popup', async () => {
        localStorage.setItem(window.ccRecap.seasonSeenKeyFor(LEAGUE), '2026');
        stubFetch(true);
        await pageLoad();
        expect(asked('/standings/recap/')).toBe(0);
        expect(document.querySelector('.recap-popup-backdrop')).toBeNull();
    });

    test('before the bracket, the weekly popup still shows', async () => {
        stubFetch(false);
        await pageLoad();
        expect(asked('/standings/recap/')).toBe(1);
        expect(kicker()).toBe('Weekly Recap');
    });
});
