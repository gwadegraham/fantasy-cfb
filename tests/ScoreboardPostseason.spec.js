// public/scoreboard.js: the postseason is one "Postseason" tab after the
// regular weeks, with a Bowls / Playoffs row under it that exists only there.
// Loaded into jsdom the way ScoreboardDefaultFilter.spec.js does it.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM, VirtualConsole } = require('jsdom');

const VIEW = `
  <select id="week-select"></select>
  <span class="week-label-name"></span><span class="week-dates"></span>
  <button id="week-prev"></button><button id="week-next"></button>
  <div id="week-strip"></div>
  <div class="sb-post-filters" hidden>
    <button class="sb-post-chip" data-post="bowl"></button>
    <button class="sb-post-chip" data-post="playoff"></button>
  </div>
  <select id="conf-filter"></select>
  <div id="scoreboard-content"></div>`;

function page() {
    const dom = new JSDOM('<!doctype html><body>' + VIEW + '</body>', { runScripts: 'outside-only',
        url: 'http://localhost/scoreboard', virtualConsole: new VirtualConsole() });
    const ctx = dom.getInternalVMContext();
    vm.runInContext(`var APP_YEAR = '2026'; var LEAGUE_CODE = 'gg'; var SPORT = 'football'; var userState = {};`, ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'scoreboard.js'), 'utf8'), ctx, { filename: 'scoreboard.js' });
    return { run: (code) => vm.runInContext(code, ctx), doc: dom.window.document };
}

const WEEKS = [
    { week: 15, key: 15, seasonType: 'regular', first: '2026-12-12T20:00:00Z', last: '2026-12-12T20:00:00Z' },
    { week: 'post', key: 'post', seasonType: 'postseason', first: '2026-12-15T22:30:00Z', last: '2027-01-03T00:30:00Z' }
];

describe('the slate URL', () => {
    test('a regular week is in the path', () => {
        expect(page().run(`sbUrl(15, false)`)).toBe('/games/scoreboard/gg/2026/15');
    });
    test('the postseason is named by season type, with no week', () => {
        const { run } = page();
        expect(run(`sbUrl(SB_POST, false)`)).toBe('/games/scoreboard/gg/2026?seasonType=postseason');
        expect(run(`sbUrl(SB_POST, true)`)).toBe('/games/scoreboard/gg/2026?seasonType=postseason&live=1');
    });
    test('no key lets the server pick', () => {
        expect(page().run(`sbUrl(null, true)`)).toBe('/games/scoreboard/gg/2026?live=1');
    });
});

describe('the week nav', () => {
    function nav(key) {
        const p = page();
        p.run(`sbState.weekMeta = ${JSON.stringify(WEEKS)}; sbState.weeks = ['15', 'post'].map(parseKey);
               sbState.key = ${JSON.stringify(key)}; renderWeekNav();`);
        return p;
    }

    test('the postseason tab says "Postseason", not a week number', () => {
        const { doc } = nav(15);
        const labels = [...doc.querySelectorAll('.sb-week-n')].map(e => e.textContent);
        expect(labels).toEqual(['Week 15', 'Postseason']);
        expect([...doc.querySelectorAll('#week-select option')].map(o => o.textContent)).toEqual(['Week 15', 'Postseason']);
    });

    test('Bowls / Playoffs show only on the postseason', () => {
        expect(nav(15).doc.querySelector('.sb-post-filters').hidden).toBe(true);
        const post = nav('post');
        expect(post.doc.querySelector('.sb-post-filters').hidden).toBe(false);
        expect(post.doc.querySelector('.week-label-name').textContent).toBe('Postseason');
        expect(post.doc.getElementById('week-next').disabled).toBe(true);
        expect(post.doc.getElementById('week-prev').disabled).toBe(false);
    });
});

describe('Bowls / Playoffs', () => {
    const GAMES = JSON.stringify([
        { id: 1, postseasonKind: 'bowl', leagueGame: false, ranked: false, home: {}, away: {} },
        { id: 2, postseasonKind: 'playoff', leagueGame: true, ranked: true, home: {}, away: {} },
        { id: 3, postseasonKind: 'playoff', leagueGame: false, ranked: true, home: {}, away: {} }
    ]);
    const ids = (p) => p.run('visibleGames().map(function (g) { return g.id; })');

    function post(kind, filter) {
        const p = page();
        p.run(`sbState.key = SB_POST; sbState.games = ${GAMES}; sbState.post = ${JSON.stringify(kind)};
               sbState.filter = ${JSON.stringify(filter || 'all')};`);
        return p;
    }

    test('neither lit is the whole postseason', () => {
        expect(ids(post(null))).toEqual([1, 2, 3]);
    });
    test('each narrows the slate to its kind', () => {
        expect(ids(post('bowl'))).toEqual([1]);
        expect(ids(post('playoff'))).toEqual([2, 3]);
    });
    test('the chips below still apply on top', () => {
        expect(ids(post('playoff', 'league'))).toEqual([2]);
    });
    test('a stale choice is ignored off the postseason', () => {
        const p = post('bowl');
        p.run('sbState.key = 15;');
        expect(ids(p)).toEqual([1, 2, 3]);
    });
});

// Through loadWeek, with the network stubbed: what a real payload does to state.
describe('loading a slate', () => {
    function load(p, payload, key) {
        p.run(`sbApi = function () { return Promise.resolve(${JSON.stringify(payload)}); };
               scheduleRefresh = function () {};`);
        return p.run(`loadWeek(${JSON.stringify(key)}, false)`);
    }

    test('the basketball route (no slate keys) still pages by week number', async () => {
        const p = page();
        await load(p, { week: 3, weeks: [{ week: 2, first: 'x', last: 'x' }, { week: 3, first: 'x', last: 'x' }], games: [] }, null);
        expect(p.run('[sbState.key, sbState.weeks]')).toEqual([3, [2, 3]]);
        expect(p.doc.getElementById('week-prev').disabled).toBe(false);
    });

    test('leaving the postseason drops the Bowls / Playoffs choice; a refresh keeps it', async () => {
        const p = page();
        const post = { key: 'post', week: null, weeks: WEEKS, games: [] };
        await load(p, post, 'post');
        p.run(`sbState.post = 'playoff';`);
        await load(p, post, 'post');
        expect(p.run('sbState.post')).toBe('playoff');
        await load(p, { key: 15, week: 15, weeks: WEEKS, games: [] }, 15);
        expect(p.run('sbState.post')).toBeNull();
    });
});
