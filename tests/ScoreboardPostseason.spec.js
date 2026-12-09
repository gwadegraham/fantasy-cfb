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
    test('"My teams" keeps a scheduled CFP game one of my teams can still reach', () => {
        const p = page();
        p.run(`window.localStorage.setItem('userId', 'me');
               sbState.key = SB_POST; sbState.post = null; sbState.filter = 'mine';
               sbState.games = [
                   { id: 'cfp-SF1', placeholder: true, contenderOwners: ['me'], home: {}, away: {} },
                   { id: 'cfp-SF2', placeholder: true, contenderOwners: ['other'], home: {}, away: {} }
               ];`);
        expect(ids(p)).toEqual(['cfp-SF1']);
        // ...and a remembered "My teams" opens on it rather than falling back to All.
        p.run(`window.localStorage.setItem(sbFilterKey(), 'mine');`);
        expect(p.run('defaultFilter(sbState.games)')).toBe('mine');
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

// A CFP game CFBD hasn't listed yet (modules/league-scoreboard.js
// shapePlaceholder): a card with no game page to open.
describe('a scheduled CFP card', () => {
    const tbd = (label) => ({ id: null, team: label, tbd: true, owner: null, rank: null, record: null, logo: null });
    const PH = {
        id: 'cfp-SF1', placeholder: true, slot: 'SF1', state: 'pre', postseasonKind: 'playoff',
        startDate: '2027-01-15T00:30:00.000Z', startTimeTbd: false, outlet: 'TNT/truTV', weather: null,
        notes: 'CFP Semifinal · Orange Bowl', leagueGame: false,
        away: tbd('Peach Bowl winner'), home: tbd('Rose Bowl winner')
    };

    function cardPage() {
        const p = page();
        p.run(`window.ccKickoff = { time: function () { return '6:30 PM'; } };`);
        return p;
    }

    test('labels instead of teams, the bowl on its own line, and no link', () => {
        const { run, doc } = cardPage();
        doc.getElementById('scoreboard-content').innerHTML = run(`cardHtml(${JSON.stringify(PH)})`);
        const card = doc.querySelector('.sb-card');
        expect(card.classList.contains('sb-placeholder')).toBe(true);
        expect(card.hasAttribute('data-game')).toBe(false);
        expect(card.getAttribute('role')).toBeNull();
        expect([...card.querySelectorAll('.sb-team-tbd')].map(e => e.textContent)).toEqual(['Peach Bowl winner', 'Rose Bowl winner']);
        expect(card.querySelectorAll('a')).toHaveLength(0);
        expect(card.querySelector('.sb-bowl-line').textContent).toBe('CFP Semifinal · Orange Bowl');
        expect(card.querySelector('.sb-meta').textContent).toBe('TNT/truTV');
    });

    test('in "My league" only for a team that might get there: not highlighted', () => {
        const { run, doc } = cardPage();
        const ph = Object.assign({}, PH, { leagueGame: true, contenderOwners: ['u1'] });
        doc.getElementById('scoreboard-content').innerHTML = run(`cardHtml(${JSON.stringify(ph)})`);
        expect(doc.querySelector('.sb-card').classList.contains('is-league')).toBe(false);
    });

    test('a tap on it opens no game; a tap on a real card does', () => {
        const { run, doc } = cardPage();
        const real = { id: 401, state: 'pre', startDate: PH.startDate, weather: null,
            away: { id: 1, team: 'A' }, home: { id: 2, team: 'B' } };
        doc.getElementById('scoreboard-content').innerHTML =
            run(`cardHtml(${JSON.stringify(PH)}) + cardHtml(${JSON.stringify(real)})`);
        const [ph, game] = doc.querySelectorAll('.sb-card');
        expect(run('cardGameId')(ph.querySelector('.sb-bowl-line'))).toBeNull();
        expect(run('cardGameId')(game.querySelector('.sb-card-head'))).toBe('401');
    });

    test('a known team on it is drawn and linked like any other', () => {
        const { run, doc } = cardPage();
        const withTeam = Object.assign({}, PH, { home: { id: 61, team: 'Georgia', rank: 3, record: '7-1',
            logo: 'http://x/61.png', owner: null, line: null, points: null, possession: false } });
        doc.getElementById('scoreboard-content').innerHTML = run(`cardHtml(${JSON.stringify(withTeam)})`);
        const link = doc.querySelector('.sb-card a.sb-team');
        expect(link.textContent).toBe('Georgia');
        expect(link.getAttribute('href')).toBe('/team?team=61');
    });

    test('it counts as a playoff game under the Playoffs filter', () => {
        const { run } = page();
        run(`sbState.key = SB_POST; sbState.post = 'playoff';
             sbState.games = [${JSON.stringify(PH)}, { id: 7, postseasonKind: 'bowl', home: {}, away: {} }];`);
        expect(run(`slateGames().map(function (g) { return g.id; })`)).toEqual(['cfp-SF1']);
    });
});
