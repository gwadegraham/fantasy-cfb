/**
 * @jest-environment jsdom
 */
// Renders public/cfpBracket.js against a payload shaped like the bracket route's
// own output.
//
// The server-side bugs this guards showed up here, not there: the client groups
// games by `g.round` to fill the four columns, so a payload whose rounds came
// back undefined produced a page with four labelled, empty columns and no error
// anywhere. A response assertion alone would not have caught that the page went
// blank, and nothing exercised this file at all.
//
// The module is an IIFE that fetches on import, so the page and its globals have
// to exist before the require.

const SEASON = 2025;

function payload(overrides) {
    const team = (teamId, school, seed, extra) => Object.assign({
        teamId, school, seed, firstRoundBye: seed <= 4, logos: [`http://x/${teamId}.png`],
        color: '112233', owner: null, score: null
    }, extra || {});

    return Object.assign({
        season: SEASON, league: 'graham-league', model: 'graham', projected: false,
        pollSource: null, pollWeek: null, format: 'twelve_team_2025', status: 'completed',
        champion: { teamId: 84, school: 'Indiana' },
        pointsByRound: { first_round: 6, quarterfinal: 6, semifinal: 6, championship: 10,
                         quarterfinalByeBonus: 6, championshipMode: 'win' },
        participants: [
            { teamId: 84, school: 'Indiana', seed: 1, firstRoundBye: true, rank: 1,
              bidType: 'auto', conference: 'Big Ten', color: '990000', logos: ['http://x/84.png'],
              owner: null, eliminatedIn: null, maxPoints: 28 },
            { teamId: 194, school: 'Ohio State', seed: 2, firstRoundBye: true, rank: 2,
              bidType: 'at-large', conference: 'Big Ten', color: 'bb0000', logos: ['http://x/194.png'],
              owner: null, eliminatedIn: 'quarterfinal', maxPoints: 12 },
            { teamId: 2655, school: 'Tulane', seed: 11, firstRoundBye: false, rank: 20,
              bidType: 'auto', conference: 'American Athletic', color: '006747', logos: ['http://x/2655.png'],
              owner: null, eliminatedIn: 'first_round', maxPoints: 6 }
        ],
        games: [
            { gameId: 401779843, round: 'first_round', bracketSlot: 'FR1', roundOrder: 1,
              bowlName: null, projectedVenue: null, feedsFrom: null,
              teams: [team(2483, 'Oregon', 5, { score: 51 }), team(256, 'James Madison', 12, { score: 34 })],
              game: { completed: true, venue: 'Autzen Stadium', startDate: '2025-12-19T22:00:00.000Z',
                      startTimeTbd: false, period: null, clock: null, situation: null,
                      outlet: 'TNT', notes: 'CFP First Round', attendance: 54000, neutralSite: false } },
            { gameId: 401769072, round: 'quarterfinal', bracketSlot: 'QF1', roundOrder: 2,
              bowlName: 'Rose Bowl', projectedVenue: null, feedsFrom: null,
              teams: [team(84, 'Indiana', 1, { score: 38 }), team(333, 'Alabama', 9, { score: 3 })],
              game: { completed: true, venue: 'Rose Bowl', startDate: '2026-01-01T22:00:00.000Z',
                      startTimeTbd: false, period: null, clock: null, situation: null,
                      outlet: 'ESPN', notes: 'CFP Quarterfinal', attendance: 90000, neutralSite: true } },
            { gameId: 401769074, round: 'semifinal', bracketSlot: 'SF1', roundOrder: 3,
              bowlName: null, projectedVenue: null, feedsFrom: null,
              teams: [team(84, 'Indiana', 1, { score: 56 }), team(2483, 'Oregon', 5, { score: 22 })],
              game: { completed: true, venue: 'Mercedes-Benz Stadium', startDate: '2026-01-09T00:30:00.000Z',
                      startTimeTbd: false, period: null, clock: null, situation: null,
                      outlet: 'ESPN', notes: 'CFP Semifinal', attendance: 70000, neutralSite: true } },
            { gameId: 401769076, round: 'championship', bracketSlot: 'CH', roundOrder: 4,
              bowlName: null, projectedVenue: null, feedsFrom: null,
              teams: [team(84, 'Indiana', 1, { score: 27 }), team(2390, 'Miami', 10, { score: 21 })],
              game: { completed: true, venue: 'Hard Rock Stadium', startDate: '2026-01-20T00:30:00.000Z',
                      startTimeTbd: false, period: null, clock: null, situation: null,
                      outlet: 'ESPN', notes: 'CFP National Championship', attendance: 65000, neutralSite: true } }
        ],
        franchiseSummary: [
            { userId: 'u1', firstName: 'Bee', lastName: 'Cee', color: 'ed5858', avatarUrl: null,
              franchise: 'Beaten', maxPoints: 18,
              teams: [{ teamId: 2483, school: 'Oregon', seed: 5, logos: ['http://x/2483.png'], color: '154733' }],
              narrative: 'Oregon reaches the Semis before falling to Indiana.' }
        ]
    }, overrides || {});
}

// The page makes two calls — the season list and the bracket itself — so the
// mock routes on URL. `seasons` defaults to empty, which is the no-switcher
// case every test below that isn't about the switcher wants.
//
// `bySeason` lets a test hand back a different bracket per year, which is the
// only way to prove a pill click actually changed what is on screen rather than
// just repainting the same payload.
async function renderPage(body, opts) {
    const o = opts || {};
    jest.resetModules();
    document.body.innerHTML = '<div id="cfp-bracket"><div class="cfp-loading">Loading bracket...</div></div>';
    global.SEASON = String(o.activeSeason || SEASON);
    global.LEAGUE = 'graham-league';
    global.userState = { user_metadata: { metadata: { userId: 'u1' } } };
    window.ccLogo = (logos) => (logos && logos[0]) || '';
    window.ccKickoff = { parts: () => ({ monthShort: 'Dec', day: 20 }) };
    window.history.replaceState({}, '', o.url || '/cfp-bracket');

    const seasons = o.seasons || [];
    global.fetch = jest.fn((url) => {
        if (String(url).endsWith('/seasons')) {
            return Promise.resolve({ ok: true, json: () => Promise.resolve({
                league: 'graham-league', active: Number(o.activeSeason || SEASON), seasons
            }) });
        }
        const year = String(url).split('/').slice(-2)[0];
        const served = (o.bySeason && o.bySeason[year]) || body;
        if (!served) {
            return Promise.resolve({ ok: false, json: () => Promise.resolve({ message: `No bracket for ${year}` }) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(served) });
    });

    require('../public/cfpBracket.js');
    await new Promise(r => setTimeout(r, 0));
    return document.getElementById('cfp-bracket');
}

const settle = () => new Promise(r => setTimeout(r, 0));

afterEach(() => {
    jest.restoreAllMocks();
    delete global.fetch;
    delete global.userState;
    window.history.replaceState({}, '', '/');
});

describe('the bracket grid', () => {
    test('each round column fills from the games it was given', async () => {
        const el = await renderPage(payload());
        const col = (n) => el.querySelectorAll(`.cfp-gc-${n} .cfp-matchup`);

        expect(col(1)).toHaveLength(1);   // first round
        expect(col(2)).toHaveLength(1);   // quarterfinal
        expect(col(3)).toHaveLength(1);   // semifinal
        expect(col(4)).toHaveLength(1);   // championship
        expect(el.querySelector('.cfp-loading')).toBeNull();
    });

    // The failure mode the server bug produced: labelled columns, no matchups,
    // no error. Nothing about the page said it was broken.
    test('a payload with no rounds leaves the columns visibly empty', async () => {
        const broken = payload();
        broken.games = broken.games.map(g => Object.assign({}, g, { round: undefined }));
        const el = await renderPage(broken);
        expect(el.querySelectorAll('.cfp-matchup')).toHaveLength(0);
        expect(el.querySelectorAll('.cfp-round-label').length).toBeGreaterThan(0);
    });

    test('scores, winners and the champion render', async () => {
        const el = await renderPage(payload());
        const ch = el.querySelector('.cfp-gc-4 .cfp-matchup');
        expect(ch.textContent).toContain('Indiana');
        expect(ch.textContent).toContain('27');
        expect(ch.querySelector('.cfp-winner .cfp-team-name').textContent).toBe('Indiana');
        expect(ch.querySelector('.cfp-loser .cfp-team-name').textContent).toBe('Miami');
        expect(el.querySelector('.cfp-champion-name').textContent).toBe('Indiana');
    });
});

describe('the field table', () => {
    test('marks the champion, an elimination and the committee rank', async () => {
        const el = await renderPage(payload());
        const rows = [...el.querySelectorAll('.cfp-field-row')];
        const rowFor = (school) => rows.find(r => r.textContent.includes(school));

        // The winner is the one team in a finished bracket with no elimination
        // round, so it used to fall through to its first-round bye and get
        // labelled BYE — a round it had long outlived.
        expect(rowFor('Indiana').querySelector('.cfp-champ-tag').textContent).toBe('CHAMP');
        expect(rowFor('Indiana').querySelector('.cfp-bye-tag')).toBeNull();
        // A bye team that lost shows why its points stopped, not the bye it had.
        expect(rowFor('Ohio State').querySelector('.cfp-out-tag').textContent).toBe('OUT');
        expect(rowFor('Ohio State').querySelector('.cfp-bye-tag')).toBeNull();
        expect(rowFor('Tulane').querySelector('.cfp-out-tag')).not.toBeNull();
        // Committee rank 20 for the 11 seed — the row that used to read "NR".
        expect(rowFor('Tulane').querySelector('.cfp-field-rank').textContent).toBe('#20');
    });

    // CHAMP replaced BYE only for a bracket that has been won. While one is
    // still being played the bye is the live fact about a top-4 seed, and the
    // badge has to keep saying so.
    test('a bracket still in progress keeps the bye badge', async () => {
        const el = await renderPage(payload({ champion: null, status: 'in_progress' }));
        const rows = [...el.querySelectorAll('.cfp-field-row')];
        const indiana = rows.find(r => r.textContent.includes('Indiana'));

        expect(indiana.querySelector('.cfp-bye-tag').textContent).toBe('BYE');
        expect(indiana.querySelector('.cfp-champ-tag')).toBeNull();
    });

    test('labels an automatic qualifier as Auto', async () => {
        const el = await renderPage(payload());
        const rows = [...el.querySelectorAll('.cfp-field-row')];
        const indiana = rows.find(r => r.textContent.includes('Indiana'));
        const ohioState = rows.find(r => r.textContent.includes('Ohio State'));
        expect(indiana.querySelector('.cfp-auto-bid')).not.toBeNull();
        expect(ohioState.querySelector('.cfp-at-large')).not.toBeNull();
    });
});

describe('the points-by-round table', () => {
    test('Graham lists a value for every round', async () => {
        const el = await renderPage(payload());
        const rows = [...el.querySelectorAll('.cfp-points-table tbody tr')]
            .map(r => r.textContent);
        expect(rows.some(t => t.startsWith('First Round') && t.includes('6'))).toBe(true);
        expect(rows.some(t => t.includes('bye bonus for top-4 seeds'))).toBe(true);
    });

    // Claunts reports first_round: 0 next to a first_round_loss, because it pays
    // for the EXIT. The row used to test `pts == null`, which a 0 never is, so
    // the table printed "First Round 0" and the seven points a first-round exit
    // is actually worth never appeared anywhere on the page.
    test('Claunts shows the first-round exit value, not a zero', async () => {
        const el = await renderPage(payload({
            model: 'claunts',
            pointsByRound: { first_round: 0, quarterfinal: 8, semifinal: 9, championship: 10,
                             first_round_loss: 7, championshipMode: 'enter' }
        }));
        const rows = [...el.querySelectorAll('.cfp-points-table tbody tr')]
            .map(r => r.textContent);
        expect(rows.some(t => t.includes('First Round (exit)') && t.includes('7'))).toBe(true);
        expect(rows.some(t => t === 'First Round0')).toBe(false);
    });
});

describe('the season switcher', () => {
    const SEASONS = [
        { season: 2026, format: null, status: 'projected', projected: true },
        { season: 2025, format: 'twelve_team_2025', status: 'completed', projected: false },
        { season: 2024, format: 'twelve_team_2024', status: 'completed', projected: false }
    ];
    const pills = (el) => [...el.querySelectorAll('.cfp-season-pill')]
        .map(p => p.getAttribute('data-season'));

    test('draws a pill per season, with the active one selected', async () => {
        const el = await renderPage(payload(), { seasons: SEASONS, activeSeason: 2026 });
        expect(pills(el)).toEqual(['2026', '2025', '2024']);
        expect(el.querySelector('.cfp-season-pill.active').getAttribute('data-season')).toBe('2026');
        // The projected year is marked so you know before you click it.
        expect(el.querySelector('[data-season="2026"] .cfp-season-dot')).not.toBeNull();
        expect(el.querySelector('[data-season="2025"] .cfp-season-dot')).toBeNull();
    });

    // One season is not a choice, and a lone pill reads as a broken control.
    test('stays hidden when there is only one season', async () => {
        const el = await renderPage(payload(), { seasons: [SEASONS[0]], activeSeason: 2026 });
        expect(el.querySelector('.cfp-seasons')).toBeNull();
    });

    test('clicking a pill loads that season and moves the selection', async () => {
        const el = await renderPage(null, {
            seasons: SEASONS, activeSeason: 2026,
            bySeason: {
                2026: payload({ season: 2026, projected: true }),
                2024: payload({ season: 2024, champion: { teamId: 84, school: 'Indiana' } })
            }
        });
        expect(el.querySelector('.cfp-subtitle').textContent).toContain('2026');

        el.querySelector('[data-season="2024"]').click();
        await settle();

        const after = document.getElementById('cfp-bracket');
        expect(after.querySelector('.cfp-subtitle').textContent).toContain('2024');
        expect(after.querySelector('.cfp-season-pill.active').getAttribute('data-season')).toBe('2024');
        expect(global.fetch).toHaveBeenCalledWith('/playoffs/bracket/2024/graham-league');
    });

    // So a switched view is a link somebody can send.
    test('the chosen season goes into the URL', async () => {
        const el = await renderPage(null, {
            seasons: SEASONS, activeSeason: 2026,
            bySeason: { 2026: payload({ season: 2026 }), 2025: payload({ season: 2025 }) }
        });
        el.querySelector('[data-season="2025"]').click();
        await settle();
        expect(new URLSearchParams(window.location.search).get('season')).toBe('2025');
    });

    test('a ?season= in the URL decides what loads', async () => {
        await renderPage(null, {
            url: '/cfp-bracket?season=2024', seasons: SEASONS, activeSeason: 2026,
            bySeason: { 2024: payload({ season: 2024 }) }
        });
        expect(global.fetch).toHaveBeenCalledWith('/playoffs/bracket/2024/graham-league');
        const el = document.getElementById('cfp-bracket');
        expect(el.querySelector('.cfp-season-pill.active').getAttribute('data-season')).toBe('2024');
    });

    // A hand-typed year, or one whose bracket the page cannot draw, would
    // otherwise render a bracket with no pill selected at all.
    test('a season the switcher does not offer falls back to the active one', async () => {
        await renderPage(null, {
            url: '/cfp-bracket?season=2023', seasons: SEASONS, activeSeason: 2026,
            bySeason: { 2026: payload({ season: 2026 }) }
        });
        expect(global.fetch).toHaveBeenCalledWith('/playoffs/bracket/2026/graham-league');
        expect(global.fetch).not.toHaveBeenCalledWith('/playoffs/bracket/2023/graham-league');
    });

    // Taking the pills away with the error would strand the reader on the year
    // that failed, with nothing on screen to get them back.
    test('the pills survive a season that fails to load', async () => {
        const el = await renderPage(null, {
            seasons: SEASONS, activeSeason: 2026,
            bySeason: { 2026: payload({ season: 2026 }) }
        });
        el.querySelector('[data-season="2025"]').click();
        await settle();

        const after = document.getElementById('cfp-bracket');
        expect(after.querySelector('.cfp-error')).not.toBeNull();
        expect(pills(after)).toEqual(['2026', '2025', '2024']);

        // And clicking back out of it works.
        after.querySelector('[data-season="2026"]').click();
        await settle();
        expect(document.getElementById('cfp-bracket').querySelector('.cfp-error')).toBeNull();
    });
});

describe('failures', () => {
    test('an error response renders the error card, not a blank page', async () => {
        jest.resetModules();
        document.body.innerHTML = '<div id="cfp-bracket"></div>';
        global.SEASON = String(SEASON);
        global.LEAGUE = 'graham-league';
        window.ccLogo = (l) => (l && l[0]) || '';
        global.fetch = jest.fn(() => Promise.resolve({
            ok: false, json: () => Promise.resolve({ message: 'No rankings available to project bracket' })
        }));

        require('../public/cfpBracket.js');
        await new Promise(r => setTimeout(r, 0));

        const el = document.getElementById('cfp-bracket');
        expect(el.querySelector('.cfp-error')).not.toBeNull();
        expect(el.textContent).toContain('No rankings available to project bracket');
    });
});

// A slot CFBD hasn't listed yet, drawn from the hand-entered schedule
// (models/cfpSchedule.js): date, venue and TV where a real game's go, but no
// link and no live state.
describe('a scheduled placeholder slot', () => {
    function withPlaceholder(scheduled, bowlName) {
        const body = payload();
        body.games = body.games.filter(g => g.round !== 'semifinal').concat([{
            gameId: null, round: 'semifinal', bracketSlot: 'SF1', roundOrder: 1,
            bowlName, projectedVenue: null, feedsFrom: null, teams: [], game: null, scheduled
        }]);
        return body;
    }
    const card = (root) => root.querySelector('.cfp-matchup[data-slot="SF1"]');

    test('shows the kickoff date, bowl, venue and TV', async () => {
        const root = await renderPage(withPlaceholder(
            { startDate: '2026-01-15T00:30:00.000Z', venue: 'Hard Rock Stadium', outlet: 'TNT/truTV' }, 'Orange Bowl'));
        const c = card(root);
        expect(c.querySelector('.cfp-pill.cfp-scheduled').textContent).toBe('Jan 14 · 6:30 PM CT');
        expect(c.querySelector('.cfp-game-bowl').textContent).toBe('Orange Bowl');
        expect(c.querySelector('.cfp-game-venue').textContent).toBe('Hard Rock Stadium');
        expect(c.querySelector('.cfp-game-outlet').textContent.trim()).toBe('TNT/truTV');
        expect(c.classList.contains('cfp-matchup-clickable')).toBe(false);
        expect(c.getAttribute('onclick')).toBeNull();
    });

    test('a venue that only repeats the bowl name is not printed twice', async () => {
        const root = await renderPage(withPlaceholder(
            { startDate: '2026-01-02T01:00:00.000Z', venue: 'Rose Bowl', outlet: null }, 'Rose Bowl'));
        const c = card(root);
        expect(c.querySelectorAll('.cfp-game-bowl')).toHaveLength(1);
        expect(c.querySelector('.cfp-game-venue')).toBeNull();
    });

    test('no schedule: no pill, no meta line, as before', async () => {
        const root = await renderPage(withPlaceholder(null, null));
        const c = card(root);
        expect(c.querySelector('.cfp-pill')).toBeNull();
        expect(c.querySelector('.cfp-matchup-meta')).toBeNull();
    });
});

// Phones (Dec 2026): the bracket grid was a 620px box scrolling both ways, so a
// swipe that started on it never reached Playoff Stakes. Below 960px the page
// now shows one round at a time behind tabs, the viewer's own stakes above
// them, and links to the sections below. jsdom applies no media queries, so
// these check the markup and behaviour, not which layout is visible.
// Dec 2026: the pill printed the day only, though CFBD had every first-round
// kickoff. The bracket pins Central for its dates, so the time is Central too.
describe('a game still to play', () => {
    const pills = (root) => [...root.querySelectorAll('.cfp-bracket-linear .cfp-scheduled')].map(p => p.textContent);

    test('shows the kickoff time in Central', async () => {
        const body = payload();
        body.games[0].game.completed = false;   // 2025-12-19T22:00Z = 4:00 PM CT
        const root = await renderPage(body);
        expect(pills(root)).toEqual(['Dec 19 · 4:00 PM CT']);
    });

    test('an unannounced kickoff shows the date alone', async () => {
        const body = payload();
        Object.assign(body.games[0].game, { completed: false, startTimeTbd: true });
        const root = await renderPage(body);
        expect(pills(root)).toEqual(['Dec 20']);   // the ccKickoff stub's date
    });
});

describe('phone round tabs', () => {
    const tabs = (root) => [...root.querySelectorAll('.cfp-round-tab')];
    const activeTab = (root) => root.querySelector('.cfp-round-tab.active').textContent;
    const activePanels = (root) => [...root.querySelectorAll('.cfp-bracket-linear .cfp-round-section.active')];

    test('one tab per round; a finished bracket opens on the title game', async () => {
        const root = await renderPage(payload());
        expect(tabs(root).map(t => t.textContent)).toEqual(['First Round', 'Quarters', 'Semis', 'Final']);
        expect(activeTab(root)).toBe('Final');
        expect(activePanels(root)).toHaveLength(1);
        expect(activePanels(root)[0].textContent).toContain('Miami');
    });

    test('opens on the first round with a game still to play', async () => {
        const body = payload();
        body.games[1].game.completed = false;   // the quarterfinal
        const root = await renderPage(body);
        expect(activeTab(root)).toBe('Quarters');
    });

    test('tapping a tab shows that round only', async () => {
        const root = await renderPage(payload());
        tabs(root)[0].click();
        expect(activeTab(root)).toBe('First Round');
        expect(activePanels(root)).toHaveLength(1);
        expect(activePanels(root)[0].textContent).toContain('James Madison');
        expect(tabs(root)[0].getAttribute('aria-selected')).toBe('true');
    });

    test('a sideways swipe changes round; a mostly vertical one does not', async () => {
        const root = await renderPage(payload());
        const linear = root.querySelector('.cfp-bracket-linear');
        const swipe = (x0, y0, x1, y1) => {
            const start = new Event('touchstart'); start.touches = [{ clientX: x0, clientY: y0 }];
            const end = new Event('touchend'); end.changedTouches = [{ clientX: x1, clientY: y1 }];
            linear.dispatchEvent(start); linear.dispatchEvent(end);
        };
        swipe(300, 400, 100, 410);          // leftward from Final: already last
        expect(activeTab(root)).toBe('Final');
        swipe(100, 400, 300, 410);          // rightward: back a round
        expect(activeTab(root)).toBe('Semis');
        swipe(100, 400, 180, 700);          // a page scroll, not a swipe
        expect(activeTab(root)).toBe('Semis');
    });

    test('the picked round survives the live refresh repaint', async () => {
        const body = payload();
        body.games[1].game.completed = false;   // a quarterfinal under way: the page re-polls
        const root = await renderPage(body);
        tabs(root)[0].click();
        window.scrollTo = jest.fn();
        const before = global.fetch.mock.calls.length;
        document.dispatchEvent(new Event('visibilitychange'));   // the same repaint the 30s tick does
        await settle(); await settle();
        expect(global.fetch.mock.calls.length).toBeGreaterThan(before);
        expect(activeTab(document.getElementById('cfp-bracket'))).toBe('First Round');
    });
});

describe('your stakes on phones', () => {
    test('shows the viewer\'s franchise, teams still alive and max points', async () => {
        const root = await renderPage(payload());
        const mine = root.querySelector('.cfp-mine');
        expect(mine.querySelector('.cfp-mine-label').textContent).toBe('Your stakes');
        expect(mine.querySelector('.cfp-mine-alive').textContent).toBe('Oregon alive');
        expect(mine.querySelector('.cfp-mine-pts').textContent).toContain('18');
    });

    test('says so once every team is out', async () => {
        const body = payload();
        body.participants.push({ teamId: 2483, school: 'Oregon', seed: 5, firstRoundBye: false, rank: 5,
            bidType: 'at-large', conference: 'Big Ten', logos: [], owner: null, eliminatedIn: 'semifinal', maxPoints: 18 });
        const root = await renderPage(body);
        expect(root.querySelector('.cfp-mine-alive').textContent).toBe('No teams left');
    });

    test('absent for someone with no franchise in the league', async () => {
        const body = payload({ franchiseSummary: [Object.assign({}, payload().franchiseSummary[0], { userId: 'someone-else' })] });
        const root = await renderPage(body);
        expect(root.querySelector('.cfp-mine')).toBeNull();
    });
});

describe('jumping to the sections below', () => {
    async function jump(setup) {
        const root = await renderPage(payload());
        const nav = document.createElement('nav');
        nav.id = 'navbar';
        nav.style.position = 'sticky';
        nav.getBoundingClientRect = () => ({ height: 64 });
        document.body.prepend(nav);
        if (setup) setup();
        root.querySelector('.cfp-stakes-section').getBoundingClientRect = () => ({ top: 900 });
        window.scrollTo = jest.fn();
        root.querySelector('.cfp-mine').click();
        document.body.style.overflowY = '';
        document.documentElement.style.overflowY = '';
        return window.scrollTo.mock.calls[0][0];
    }

    test('a pinned navbar: lands below it, with a gap', async () => {
        expect(await jump()).toEqual({ top: 900 - 64 - 16, behavior: 'smooth' });
    });

    // Measured on the real phone page: body is its own scroll container there,
    // so the sticky navbar scrolls away and reserving its height left an 86px
    // gap above Playoff Stakes.
    test('a navbar that scrolls away: just the gap', async () => {
        // overflow-x: hidden on both, as the real stylesheet sets them; browsers
        // compute overflow-y to auto alongside it.
        const setup = () => { document.documentElement.style.overflowY = 'auto'; document.body.style.overflowY = 'auto'; };
        expect(await jump(setup)).toEqual({ top: 900 - 16, behavior: 'smooth' });
    });

    test('the more-below row links every section that exists', async () => {
        const root = await renderPage(payload());
        const links = [...root.querySelectorAll('.cfp-more-below a')].map(a => a.getAttribute('data-jump'));
        expect(links).toEqual(['.cfp-stakes-section', '.cfp-points-section', '.cfp-field-section']);
        links.forEach(sel => expect(root.querySelector(sel)).not.toBeNull());
    });
});

// The 24-team bracket (2027+): a Second Round column between the First Round
// and the quarterfinals, and the bye bonus on the Second Round.
describe('a 24-team bracket', () => {
    const fmt24 = { teamCount: 24, rounds: ['first_round', 'second_round', 'quarterfinal', 'semifinal', 'championship'],
        byeCount: 8, byeEntryRound: 'second_round' };
    const slot = (round, n, teams) => ({ gameId: null, round, bracketSlot: `${round}-${n}`, roundOrder: n,
        bowlName: null, projectedVenue: null, feedsFrom: null, teams, game: null });
    const t = (teamId, seed) => ({ teamId, school: 'Seed ' + seed, seed, firstRoundBye: seed <= 8,
        logos: [`http://x/${teamId}.png`], color: '112233', owner: null, score: null });
    function payload24(overrides) {
        const games = [];
        for (let i = 1; i <= 8; i++) games.push(slot('first_round', i, [t(100 + 33 - (8 + i), 33 - (8 + i)), t(100 + 8 + i, 8 + i)]));
        for (let i = 1; i <= 8; i++) games.push(slot('second_round', i, [null, t(100 + i, i)]));
        for (let i = 1; i <= 4; i++) games.push(slot('quarterfinal', i, []));
        games.push(slot('semifinal', 1, []), slot('semifinal', 2, []), slot('championship', 1, []));
        return payload(Object.assign({
            season: 2027, format: 'twenty_four_team_projected', status: 'projected', projected: true,
            champion: null, cfpFormat: fmt24, games,
            pointsByRound: { first_round: 6, second_round: 6, quarterfinal: 6, semifinal: 6, championship: 10,
                quarterfinalByeBonus: 6, championshipMode: 'win' }
        }, overrides || {}));
    }

    test('draws five round columns, the Second Round second', async () => {
        const el = await renderPage(payload24(), { activeSeason: 2027 });
        const col = (n) => el.querySelectorAll(`.cfp-bracket-grid .cfp-gc-${n} .cfp-matchup`);
        expect(el.querySelector('.cfp-bracket-grid--5')).not.toBeNull();
        expect(col(1)).toHaveLength(8);
        expect(col(2)).toHaveLength(8);
        expect(col(3)).toHaveLength(4);
        expect(col(4)).toHaveLength(2);
        expect(col(5)).toHaveLength(1);
        expect(el.querySelector('.cfp-gc-2 .cfp-round-label').textContent).toBe('Second Round');
    });

    test('the bye bonus shows on Second Round games, not quarterfinals', async () => {
        const el = await renderPage(payload24(), { activeSeason: 2027 });
        expect(el.querySelectorAll('.cfp-bracket-grid .cfp-gc-2 .cfp-bye-bonus')).toHaveLength(8);
        expect(el.querySelectorAll('.cfp-bracket-grid .cfp-gc-3 .cfp-bye-bonus')).toHaveLength(0);
    });

    test('phones get five short tabs', async () => {
        const el = await renderPage(payload24(), { activeSeason: 2027 });
        const tabs = [...el.querySelectorAll('.cfp-round-tab')].map(b => b.textContent);
        expect(tabs).toEqual(['Round 1', 'Round 2', 'Quarters', 'Semis', 'Final']);
    });

    test('the points table lists the Second Round and the top-8 bye bonus', async () => {
        const el = await renderPage(payload24(), { activeSeason: 2027 });
        const rows = [...el.querySelectorAll('.cfp-points-table tbody tr')].map(r => r.textContent);
        expect(rows.some(r => r.startsWith('Second Round6') && r.includes('top-8 seeds'))).toBe(true);
        expect(rows.some(r => r.startsWith('Quarterfinal') && r.includes('bye'))).toBe(false);
    });

    test('Claunts shows one "out before the Quarterfinals" row, not two zeros', async () => {
        const el = await renderPage(payload24({ model: 'claunts',
            pointsByRound: { first_round: 0, second_round: 0, quarterfinal: 8, semifinal: 9, championship: 10,
                first_round_loss: 7, championshipMode: 'enter' } }), { activeSeason: 2027 });
        const rows = [...el.querySelectorAll('.cfp-points-table tbody tr')].map(r => r.textContent);
        expect(rows).toContain('Out before the Quarterfinals7');
        expect(rows.some(r => r.startsWith('Second Round'))).toBe(false);
    });
});
