/**
 * @jest-environment jsdom
 *
 * public/team.js — the football team page on the shared kit (#506 Phase 2).
 * Renders one page model and asserts what a manager reads: the team-colour
 * hero with the records as the biggest numbers, whose roster the team is on
 * (or that it is undrafted), the sticky tabs that replaced the collapse
 * carets, the fantasy points on every game row, and that the sections the
 * old long scroll carried are all still somewhere.
 */

const fs = require('fs');
const path = require('path');

window.ccKickoff = require('../public/kickoff-day.js');
window.ccLogo = require('../public/logo.js').pickLogo;
window.ccPollPick = require('../public/poll-pick.js');
const KIT = fs.readFileSync(path.join(__dirname, '..', 'public', 'sport-page.js'), 'utf8');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'team.js'), 'utf8');
beforeAll(() => {
    (0, eval)(KIT);
    // team.js only assigns window.onload at the top level, so evaluating it
    // defines the page's functions without booting it.
    (0, eval)(SRC);
});
beforeEach(() => { window.matchMedia = (q) => ({ matches: /reduce/.test(q) }); });
afterEach(() => { delete window.ccLeague; });

const DUKE = 150, GT = 59, UNC = 153, WM = 2729, UVA = 258;

const game = (id, o) => Object.assign({
    id, season: 2026, week: 1, seasonType: 'regular', startDate: '2026-09-05T23:00:00.000Z', startTimeTbd: false,
    neutralSite: false, completed: true, homeId: DUKE, homeTeam: 'Duke', awayId: WM, awayTeam: 'William & Mary',
    homePoints: 62, awayPoints: 7, outlet: 'ACC Network'
}, o);

function model(o) {
    return Object.assign({
        team: {
            id: DUKE, school: 'Duke', mascot: 'Blue Devils', color: '00539b', logos: ['https://x/500/150.png'],
            twitter: '@DukeFootball', location: { name: 'Wallace Wade Stadium', city: 'Durham', state: 'NC', capacity: 40004, grass: true },
            seasons: [{ season: 2025 }, { season: 2026 }]
        },
        seasonObj: {
            season: 2026, conference: 'ACC', coach: 'Manny Diaz', cumulativeScoreV2: 5, cumulativeScoreV1: 9,
            spRank: 34, spRating: 10.2, fpiRank: 30, talentRank: 69, returningProduction: 17.1, expectedWins: 5.5,
            weeklyScore: [
                { week: 1, seasonType: 'regular', scoreV1: 4, scoreV2: 2 },
                { week: 2, seasonType: 'regular', scoreV1: 3, scoreV2: 3 }
            ]
        },
        year: 2026,
        scoreCode: 'cumulativeScoreV2',
        record: { total: { wins: 2, losses: 0 }, conferenceGames: { wins: 1, losses: 0 } },
        logos: [{ id: GT, logos: ['https://x/500/59.png'] }],
        recruiting: { rank: 71 },
        schedule: [
            game(1),
            game(2, { week: 2, startDate: '2026-09-12T23:00:00.000Z', homeId: UVA, homeTeam: 'Virginia', awayId: DUKE, awayTeam: 'Duke', homePoints: 20, awayPoints: 24, outlet: null }),
            game(3, { week: 3, startDate: '2099-10-10T19:30:00.000Z', completed: false, homeId: GT, homeTeam: 'Georgia Tech', awayId: DUKE, awayTeam: 'Duke', homePoints: null, awayPoints: null, outlet: 'ESPN' }),
            game(4, { week: 4, startDate: '2099-10-17T04:00:00.000Z', startTimeTbd: true, completed: false, homeId: DUKE, homeTeam: 'Duke', awayId: UNC, awayTeam: 'North Carolina', homePoints: null, awayPoints: null, outlet: null })
        ],
        rankings: [],
        bettingLines: [
            { homeTeam: 'Georgia Tech', awayTeam: 'Duke', lines: [{ provider: 'Bovada', formattedSpread: 'Georgia Tech -1' }, { provider: 'DraftKings', formattedSpread: 'Duke -4.5' }] },
            { homeTeam: 'Duke', awayTeam: 'North Carolina', lines: [{ provider: 'DraftKings', formattedSpread: 'North Carolina -6.5' }] }
        ],
        owner: null,
        fantasyRank: { rank: 14, total: 264 },
        playerLeaders: { leaders: { passing: [{ name: 'Walker Eget', pos: 'QB', YDS: 721, TD: 6, INT: 1, PCT: 0.62 }] } },
        teamStats: { team: 'Duke', games: 2, stats: { totalYards: 900, totalYardsOpponent: 500, rushingYards: 400, netPassingYards: 500, turnovers: 1, sacks: 4, thirdDowns: 20, thirdDownConversions: 9 } },
        standings: buildStandings(
            [{ teamId: GT, conferenceGames: { wins: 0, losses: 1 }, total: { wins: 1, losses: 3 } },
             { teamId: DUKE, conferenceGames: { wins: 1, losses: 0 }, total: { wins: 2, losses: 0 } },
             { teamId: UVA, conferenceGames: { wins: 1, losses: 1 }, total: { wins: 3, losses: 1 } }],
            [{ id: UVA, school: 'Virginia' }, { id: GT, school: 'Georgia Tech' }, { id: DUKE, school: 'Duke' }])
    }, o || {});
}

function render(m, opts = {}) {
    window.history.replaceState(null, '', '/team?team=150' + (opts.hash ? '#' + opts.hash : ''));
    document.head.innerHTML = '<title data-league-title="Team">Team</title>';
    document.body.innerHTML = '<main class="sp-page ft" id="team-page"></main>';
    window.ccLeague = Object.assign({
        sport: () => 'football', name: () => 'The Polar Depressed',
        title: (p) => p + ' · The Polar Depressed · Campus Clash'
    }, opts.league || {});
    ftPage.bound = false;
    renderTeamPage(m);
    return document.getElementById('team-page');
}
const txt = (sel) => Array.from(document.querySelectorAll(sel)).map(n => n.textContent.replace(/\s+/g, ' ').trim()).join(' | ');
const tab = (name) => document.querySelector('.sp-tab[data-tab="' + name + '"]').click();

describe('the hero', () => {
    test('team colour on the kit’s hero, over a drawn field', () => {
        render(model());
        const hero = document.querySelector('.sp-hero.team.ft-hero');
        expect(hero.getAttribute('style')).toContain('--team:#00539b');
        expect(hero.querySelector('svg.ft-field')).not.toBeNull();
        expect(txt('.ft-school')).toBe('DUKE');
        expect(txt('.ft-mascot')).toBe('Blue Devils · ACC · Wallace Wade Stadium');
    });

    test('records are the biggest numbers: overall, conference, season points', () => {
        render(model());
        expect(txt('.ft-rec .n')).toBe('2–0 | 1–0 | 5');
        expect(txt('.ft-rec .l')).toBe('Overall | ACC | Season pts');
    });

    test('SP+, FPI and the projection ride as chips', () => {
        render(model());
        expect(txt('.ft-chips')).toContain('SP+ #34');
        expect(txt('.ft-chips')).toContain('FPI #30');
        expect(txt('.ft-chips')).toContain('Proj. 5.5 wins');
    });

    test('the season picker survives, and the form marks are the kit’s', () => {
        render(model());
        expect(document.querySelectorAll('.ft-season option')).toHaveLength(2);
        expect(txt('.ft-form .sp-wl')).toBe('W | W');
    });

    test('a season not yet played says Preseason rather than leaving a bare 0–0', () => {
        render(model({ schedule: [game(3, { completed: false, homePoints: null, awayPoints: null })], record: undefined }));
        expect(txt('.ft-chips')).toContain('2026 Preseason');
        expect(document.querySelector('.ft-form')).toBeNull();
    });

    test('the tab title names the team and the league', () => {
        render(model());
        expect(document.title).toBe('Duke Blue Devils · The Polar Depressed · Campus Clash');
    });
});

describe('the owner strip', () => {
    test('undrafted says so, naming the league', () => {
        render(model());
        expect(document.querySelector('.sp-own.free')).not.toBeNull();
        expect(txt('.sp-own')).toBe('Undrafted in The Polar Depressed, 2026');
    });

    test('drafted: whose roster, linked, and what it has banked them', () => {
        render(model({ owner: { userId: 'u1', name: 'Garrett Graham', franchiseName: 'Name, Image, & Sadness', points: { 1: 2, 2: 3 } } }));
        const strip = document.querySelector('a.sp-own');
        expect(strip.getAttribute('href')).toBe('/userHome?user=u1');
        expect(txt('.sp-own .who')).toContain('On Name, Image, & Sadness’s roster');
        expect(txt('.sp-own .pts .n')).toBe('+5');
    });

    test('a basketball league drafts no football teams: no strip at all', () => {
        render(model(), { league: { sport: () => 'basketball' } });
        expect(document.querySelector('.sp-own')).toBeNull();
    });
});

describe('the tabs replace the collapse carets', () => {
    test('Overview · Schedule · Stats · <Conference> · News, sticky, Overview first', () => {
        render(model());
        expect(txt('.sp-tabs .sp-tab')).toBe('Overview | Schedule | Stats | ACC | News');
        expect(document.querySelector('.sp-tab.on').getAttribute('data-tab')).toBe('overview');
        expect(document.querySelector('.drop, .fa-caret-down')).toBeNull();
    });

    test('an independent has no conference tab', () => {
        render(model({ standings: [] }));
        expect(document.querySelector('[data-tab="conference"]')).toBeNull();
    });

    test('a tab repaints the panel and rides in the hash', () => {
        render(model());
        tab('stats');
        expect(window.location.hash).toBe('#stats');
        expect(txt('.ft-panel .sp-h')).toContain('Team stats');
        expect(document.querySelector('.sp-tab.on').getAttribute('data-tab')).toBe('stats');
    });

    test('a shared link lands on its tab; an unknown one on Overview', () => {
        render(model(), { hash: 'schedule' });
        expect(document.querySelector('.ft-panel .sp-games')).not.toBeNull();
        render(model(), { hash: 'nonsense' });
        expect(document.querySelector('.sp-tab.on').getAttribute('data-tab')).toBe('overview');
    });

    test('the peek’s button opens the full table', () => {
        render(model());
        document.querySelector('.sp-peek-more').click();
        expect(window.location.hash).toBe('#conference');
        expect(document.querySelectorAll('.ft-panel .sp-st tbody tr')).toHaveLength(3);
    });
});

describe('every section the long scroll had is still on a tab', () => {
    test('Overview: next game, season numbers, outlook, weekly points, standings peek, programme', () => {
        render(model());
        expect(txt('.ft-panel .sp-h')).toBe('Next up | Season | Outlook | Weekly points | ACC1st of 3 | Program');
        expect(txt('.sp-next')).toContain('Georgia Tech');
        expect(txt('.sp-next-pay')).toBe('−4.5');
        expect(txt('.ft-tile')).toContain('#14 of 264');
        expect(txt('.ft-tile')).toContain('#71');
        expect(txt('.ft-chips-row')).toContain('Talent #69');
        expect(txt('.ft-chips-row')).toContain('17.1% returning');
        expect(document.querySelectorAll('.ft-week')).toHaveLength(2);
        expect(txt('.ft-kvs')).toContain('Manny Diaz');
        expect(txt('.ft-kvs')).toContain('40,004');
        expect(txt('.ft-kvs')).toContain('@DukeFootball');
    });

    test('Stats: team stats (points off the games) and season leaders', () => {
        render(model(), { hash: 'stats' });
        expect(txt('.ft-kv')).toContain('Total YPG450.0');
        expect(txt('.ft-kv')).toContain('Points / game43.0');
        expect(txt('.tv-pl-name')).toBe('Walker Eget');
        expect(txt('.tv-pl-player .tv-pl-stat-cell')).toContain('62%');
    });

    test('Stats says so when there is nothing yet', () => {
        const unplayed = model().schedule.map(g => Object.assign({}, g, { completed: false }));
        render(model({ playerLeaders: null, teamStats: null, schedule: unplayed }), { hash: 'stats' });
        expect(txt('.ft-panel .sp-empty')).toContain('arrive once the season kicks off');
    });

    test('a stat CFBD does not carry for the season is left out, not shown as 0.0', () => {
        const teamStats = { team: 'Duke', games: 12, stats: { totalYards: 4800, thirdDowns: 100, thirdDownConversions: 40 } };
        render(model({ teamStats }), { hash: 'stats' });
        expect(txt('.ft-panel')).not.toContain('Sacks / game');
        render(model({ teamStats: { team: 'Duke', games: 12, stats: Object.assign({ sacks: 24 }, teamStats.stats) } }), { hash: 'stats' });
        expect(txt('.ft-panel')).toContain('Sacks / game2.0');
    });

    test('an all-caps CFBD bowl note is set in title case; mixed case is left alone', () => {
        expect(ftNote('ALLSTATE SUGAR BOWL - SEMIFINAL')).toBe('Allstate Sugar Bowl - Semifinal');
        expect(ftNote('CFP NATIONAL CHAMPIONSHIP PRESENTED BY AT&T')).toBe('CFP National Championship Presented by AT&T');
        expect(ftNote('SEC Championship')).toBe('SEC Championship');
        expect(ftNote('SOFI HAWAII BOWL')).toBe('SoFi Hawaii Bowl');
        expect(ftNote('DXL FRISCO BOWL')).toBe('DXL Frisco Bowl');
    });

    test('a season the team was not FBS says so on Stats, with no 0–0 record', () => {
        const d = model({ seasonObj: { season: 2015, notFbs: true }, schedule: [], record: null, year: 2015, teamStats: null, playerLeaders: null });
        expect(ftStats(d)).toContain('was not an FBS team in 2015');
        expect(ftHero(d)).not.toContain('Overall');
    });

    test('on a named season, links to other teams keep it', () => {
        render(model({ pinned: true, year: 2016 }), { hash: 'schedule' });
        const links = [...document.querySelectorAll('.ft-panel a.ft-team')].map(a => a.getAttribute('href'));
        expect(links.length).toBeGreaterThan(0);
        expect(links.every(h => /&season=2016$/.test(h))).toBe(true);
        render(model(), { hash: 'schedule' });
        expect(document.querySelector('.ft-panel a.ft-team').getAttribute('href')).not.toContain('season=');
    });

    // A past season has no kickoff to wait for.
    test('Stats for a played season with nothing stored says it is not on file', () => {
        render(model({ playerLeaders: null, teamStats: null, year: 2016 }), { hash: 'stats' });
        expect(txt('.ft-panel .sp-empty')).toBe('No team stats or season leaders on file for 2016.');
    });

    test('a finished regular season shows wins against the projection', () => {
        const done = model().schedule.map(g => Object.assign({}, g, { completed: true, homePoints: 1, awayPoints: 0 }));
        render(model({ schedule: done }));
        expect(txt('.ft-tile')).toContain('vs 5.5 expected');
    });
});

describe('the schedule: game rows with fantasy points', () => {
    const rows = () => Array.from(document.querySelectorAll('.sp-gr:not(.div)'));

    test('one row a game, from the viewed team’s side: mark, opponent, result', () => {
        render(model(), { hash: 'schedule' });
        const r = rows();
        expect(r).toHaveLength(4);
        expect(r[0].querySelector('.nm').textContent).toContain('vs');
        expect(r[0].querySelector('.nm').textContent).toContain('William & Mary');
        expect(r[0].querySelector('.res').textContent).toBe('W 62–7');
        expect(r[1].querySelector('.nm').textContent).toContain('@');
        expect(r[1].querySelector('.res').textContent).toBe('W 24–20');
        expect(r[0].querySelector('a.d').getAttribute('href')).toBe('/game/1');
        expect(txt('.sp-gr.div')).toBe('Up next');
    });

    test('a tap anywhere on the row opens the game; only the name opens the opponent', () => {
        render(model(), { hash: 'schedule' });
        const go = jest.spyOn(window, 'ftGo').mockImplementation(() => {});
        const row = rows()[0];
        row.querySelector('.note').click();
        row.querySelector('.ft-v').click();
        expect(go.mock.calls).toEqual([['/game/1'], ['/game/1']]);
        expect(row.querySelector('a.ft-team').getAttribute('href')).toBe('/team?team=' + WM);
        expect(row.querySelector('a.ft-team').textContent).toBe('William & Mary');
        row.querySelector('a.ft-team').click();
        expect(go).toHaveBeenCalledTimes(2);
    });

    test('an undrafted team’s points come off its own weekly rows, in this league’s model', () => {
        render(model(), { hash: 'schedule' });
        expect(rows().map(r => r.querySelector('.p').textContent)).toEqual(['+2', '+3', '', '']);
        render(model({ scoreCode: 'cumulativeScoreV1' }), { hash: 'schedule' });
        expect(rows().map(r => r.querySelector('.p').textContent)).toEqual(['+4', '+3', '', '']);
    });

    test('a drafted team’s are what it banked its manager, game by game', () => {
        render(model({ owner: { userId: 'u', name: 'G', franchiseName: 'F', points: { 1: 0, 2: 6 } } }), { hash: 'schedule' });
        expect(rows().map(r => r.querySelector('.p').textContent)).toEqual(['0', '+6', '', '']);
    });

    test('two games in one week can’t be split: the week’s total sits on the later, and says so', () => {
        const sched = model().schedule.slice();
        sched[1] = Object.assign({}, sched[1], { week: 1 });
        render(model({ schedule: sched }), { hash: 'schedule' });
        const p = rows().map(r => r.querySelector('.p'));
        expect(p[0].textContent).toBe('');
        expect(p[1].textContent).toBe('+2');
        expect(p[1].getAttribute('title')).toContain('two games');
    });

    test('the spread from the viewed team’s side, DraftKings first', () => {
        render(model(), { hash: 'schedule' });
        expect(rows()[2].querySelector('.res').textContent).toBe('−4.5');
        expect(rows()[3].querySelector('.res').textContent).toBe('+6.5');
    });

    test('a spread or rank off the feed is escaped, not markup', () => {
        const m = model();
        m.bettingLines[0].lines[1].formattedSpread = 'Duke -<b>x</b>';
        m.rankings = [{ season: 2026, week: 3, polls: [{ poll: 'AP Top 25', ranks: [{ school: 'Georgia Tech', rank: '<i>9</i>' }] }] }];
        render(m, { hash: 'schedule' });
        expect(rows()[2].querySelector('.res b')).toBeNull();
        expect(rows()[2].querySelector('.ft-rk i')).toBeNull();
        expect(rows()[2].querySelector('.ft-rk').textContent).toBe('<i>9</i>');
    });

    // Nov 2026: Texas's next game (a week with no poll doc yet) showed AP #8;
    // the newest doc had the committee at #5.
    test('an upcoming game in a week with no poll yet shows the newest committee rank', () => {
        const m = model();
        m.rankings = [{ season: 2026, week: 2, polls: [
            { poll: 'AP Top 25', ranks: [{ school: 'Georgia Tech', rank: 9 }] },
            { poll: 'Playoff Committee Rankings', ranks: [{ school: 'Georgia Tech', rank: 4 }] }
        ] }];
        render(m, { hash: 'schedule' });
        expect(rows()[2].querySelector('.ft-rk').textContent).toBe('4');
    });

    test('says which zone the times are in', () => {
        render(model(), { hash: 'schedule' });
        expect(txt('.ft-panel .sp-h small')).toMatch(/^All times \S+/);
    });
});

describe('buildStandings', () => {
    test('conference win % first, so 4–0 sits above 5–1', () => {
        const rows = buildStandings(
            [{ teamId: 1, conferenceGames: { wins: 5, losses: 1 }, total: { wins: 6, losses: 1 } },
             { teamId: 2, conferenceGames: { wins: 4, losses: 0 }, total: { wins: 5, losses: 2 } }],
            [{ id: 1, school: 'A' }, { id: 2, school: 'B' }, { id: 3, school: 'C' }]);
        expect(rows.map(r => r.team)).toEqual(['B', 'A', 'C']);
        expect(rows[2].conferenceGames.wins).toBe(0);
    });

    test('no records yet: alphabetical', () => {
        expect(buildStandings({ message: 'No conference records' }, [{ id: 1, school: 'b' }, { id: 2, school: 'A' }]).map(r => r.team)).toEqual(['A', 'b']);
    });
});

describe('loadTeamPage asks about the league being viewed', () => {
    test('with nothing in storage yet, another league’s franchise is not named the owner', async () => {
        window.ccSeasonOf = require('../public/season-of.js');
        window.localStorage.clear();
        window.history.replaceState(null, '', '/team?team=150');
        document.head.innerHTML = '<title>Team</title>';
        document.body.innerHTML = '<main class="sp-page ft" id="team-page"></main>';
        window.ccLeague = { sport: () => 'football', name: () => 'The Polar Depressed', title: (p) => p };
        window.ccLeagueCode = () => 'graham-league';
        const doc = { id: DUKE, school: 'Duke', mascot: 'Blue Devils', logos: [], seasons: [{ season: 2026, conference: 'ACC', weeklyScore: [{ week: 1 }] }] };
        // A basketball franchise owns basketball team 150 — Duke's football id.
        const users = [{ _id: 'h1', league: 'hoops-league', firstName: 'H', seasons: [{ season: 2026, franchiseName: 'Bracket Busters', teams: [{ id: 150 }] }] },
            { _id: 'g1', league: 'graham-league', firstName: 'G', seasons: [{ season: 2026, franchiseName: 'Hogs', teams: [{ id: GT }] }] }];
        global.fetch = jest.fn((url) => Promise.resolve({ status: 200, ok: true,
            json: () => Promise.resolve(/\/teams\/info\//.test(url) ? [doc] : /\/users\/season\//.test(url) ? users : []) }));
        ftPage.bound = false;
        await loadTeamPage();
        expect(txt('.sp-own')).toContain('Undrafted');
        expect(txt('.sp-own')).not.toContain('Bracket Busters');
        delete window.ccLeagueCode;
    });
});

describe('the owner lookup (#526 QA)', () => {
    const boot = async (fetchImpl, code = 'graham-league', url = '/team?team=150') => {
        window.ccSeasonOf = require('../public/season-of.js');
        window.localStorage.clear();
        window.history.replaceState(null, '', url);
        document.head.innerHTML = '<title>Team</title>';
        document.body.innerHTML = '<main class="sp-page ft" id="team-page"></main>';
        window.ccLeague = { sport: () => 'football', name: () => 'The Polar Depressed', title: (p) => p };
        window.ccLeagueCode = () => code;
        global.fetch = jest.fn(fetchImpl);
        ftPage.bound = false;
        await loadTeamPage();
        delete window.ccLeagueCode;
    };
    const doc = { id: DUKE, school: 'Duke', mascot: 'Blue Devils', logos: [], seasons: [{ season: 2026, conference: 'ACC', weeklyScore: [{ week: 1 }] }] };
    const answer = (users, status = 200) => (url) => Promise.resolve({ status, ok: status === 200,
        json: () => Promise.resolve(/\/teams\/info\//.test(url) ? [doc] : /\/users\/season\//.test(url) ? users : []) });

    test('a lookup that fails says nothing about ownership, not "Undrafted"', async () => {
        await boot(answer({ message: 'boom' }, 500));
        expect(txt('.sp-own')).toBe('');
    });

    test('no league to scope to: no lookup at all, and no strip', async () => {
        await boot(answer([]), '');
        expect(global.fetch.mock.calls.some(c => /\/users\/season\//.test(c[0]))).toBe(false);
        expect(txt('.sp-own')).toBe('');
    });

    test('a stale league in browser storage is not used: no lookup, no strip', async () => {
        window.ccSeasonOf = require('../public/season-of.js');
        window.history.replaceState(null, '', '/team?team=150');
        document.head.innerHTML = '<title>Team</title>';
        document.body.innerHTML = '<main class="sp-page ft" id="team-page"></main>';
        window.ccLeague = { sport: () => 'football', name: () => 'The Polar Depressed', title: (p) => p };
        window.ccLeagueCode = () => '';
        window.localStorage.setItem('leagueCode', 'claunts-league');
        global.fetch = jest.fn(answer([]));
        ftPage.bound = false;
        await loadTeamPage();
        delete window.ccLeagueCode;
        expect(global.fetch.mock.calls.some(c => /\/users\/season\//.test(c[0]))).toBe(false);
        expect(txt('.sp-own')).toBe('');
    });

    // UAB had no team in 2015; the page must say so, not show 2026 under a
    // 2015 URL.
    test('a named season the team has no entry for stays that season', async () => {
        const urls = [];
        await boot(url => { urls.push(url); return answer([])(url); }, 'graham-league', '/team?team=150&season=2015');
        window.history.replaceState(null, '', '/team?team=150');
        expect(urls.some(u => /\/games\/season\/2015\//.test(u))).toBe(true);
        expect(urls.some(u => /\/games\/season\/2026\//.test(u))).toBe(false);
        expect(document.querySelector('.ft-hero').textContent).toContain('Not FBS in 2015');
        expect(document.querySelector('.ft-season').value).toBe('2015');
        expect(ftSchedule(ftPage.data)).toContain('Duke played no FBS games in 2015.');
    });

    // A team that joined FBS mid-league is no one's pick that year.
    test('a not-FBS season shows no owner strip or season points, even in a league season', async () => {
        await boot(answer([{ _id: 'u1', league: 'graham-league', firstName: 'G', seasons: [{ season: 2015, franchiseName: 'Hogs', teams: [{ id: GT }] }] }]),
            'graham-league', '/team?team=150&season=2015');
        window.history.replaceState(null, '', '/team?team=150');
        expect(ftPage.data.preLeague).toBe(true);
        expect(document.querySelector('.ft-hero').textContent).not.toContain('Season pts');
        expect(txt('.sp-own')).toBe('');
    });

    test('a year outside the stored range is not called "not FBS"', async () => {
        await boot(answer([]), 'graham-league', '/team?team=150&season=2031');
        window.history.replaceState(null, '', '/team?team=150');
        expect(document.querySelector('.ft-hero').textContent).not.toContain('Not FBS');
    });

    test('a league season where no manager has the team is "Undrafted"', async () => {
        await boot(answer([{ _id: 'u1', league: 'graham-league', firstName: 'G', seasons: [{ season: 2026, franchiseName: 'Hogs', teams: [{ id: GT }] }] }]));
        expect(txt('.sp-own')).toContain('Undrafted');
        expect(document.querySelector('.ft-rec').textContent).toMatch(/Season pts/);
    });

    // 2014-2022 are stored for their real results; the league played none of
    // them, so nothing on the page may talk about a draft or fantasy points.
    test('a season the league did not play: no owner strip, no season points, no points note', async () => {
        await boot(answer([{ _id: 'h1', league: 'hoops-league', firstName: 'H', seasons: [{ season: 2026, teams: [{ id: GT }] }] }]));
        expect(txt('.sp-own')).toBe('');
        expect(document.querySelector('.ft-rec').textContent).not.toMatch(/Season pts/);
        expect(document.getElementById('team-page').textContent).not.toMatch(/Season pts|Undrafted/);
    });

    test('the schedule drops its fantasy-points note for a season the league did not play', () => {
        expect(ftSchedule(model())).toContain('fantasy points');
        expect(ftSchedule(model({ preLeague: true }))).not.toContain('fantasy points');
    });

    test('an older season, whose rows carry no game id, still totals what was banked', async () => {
        const users = [{ _id: 'u1', league: 'graham-league', firstName: 'G', seasons: [{ season: 2026, franchiseName: 'Hogs',
            teams: [{ id: DUKE }], weeklyScore: [
                { week: 1, scoreByTeam: [{ teamId: DUKE, score: 3 }] },                 // 2024 shape: team id, no game id
                { week: 2, scoreByTeam: [{ team: 'Duke', score: 2 }] }                  // 2023 shape: the school only
            ] }] }];
        await boot(answer(users));
        expect(txt('.sp-own')).toContain('+5');
    });

    test('points banked include the Captain bonus', async () => {
        const users = [{ _id: 'u1', league: 'graham-league', firstName: 'G', seasons: [{ season: 2026, franchiseName: 'Hogs',
            teams: [{ id: DUKE }], weeklyScore: [{ week: 1, captainTeamId: DUKE, captainBonus: 4, scoreByTeam: [{ teamId: DUKE, gameId: 77, score: 4 }] }] }] }];
        await boot(answer(users));
        expect(txt('.sp-own')).toContain('+8');                       // 4 base + 4 captain bonus
    });
});

describe('a basketball league viewing a football team page', () => {
    test('no owner is looked up, so the points column falls back to the team\'s own weeks', async () => {
        window.ccSeasonOf = require('../public/season-of.js');
        window.history.replaceState(null, '', '/team?team=150');
        document.head.innerHTML = '<title>Team</title>';
        document.body.innerHTML = '<main class="sp-page ft" id="team-page"></main>';
        window.ccLeague = { sport: () => 'basketball', name: () => 'Hardwood Heroes', title: (p) => p };
        window.ccLeagueCode = () => 'hoops-league';
        const doc = { id: DUKE, school: 'Duke', mascot: 'Blue Devils', logos: [], seasons: [{ season: 2026, conference: 'ACC', weeklyScore: [{ week: 1 }] }] };
        // A basketball franchise in the viewed league owns basketball team 150 — Duke's football id.
        const users = [{ _id: 'h1', league: 'hoops-league', firstName: 'H', seasons: [{ season: 2026, franchiseName: 'Bracket Busters',
            teams: [{ id: 150 }], weeklyScore: [{ week: 1, scoreByTeam: [{ teamId: 150, gameId: 999999, score: 5 }] }] }] }];
        global.fetch = jest.fn((url) => Promise.resolve({ status: 200, ok: true,
            json: () => Promise.resolve(/\/teams\/info\//.test(url) ? [doc] : /\/users\/season\//.test(url) ? users : []) }));
        ftPage.bound = false;
        await loadTeamPage();
        expect(global.fetch.mock.calls.some(c => /\/users\/season\//.test(c[0]))).toBe(false);
        expect(txt('.sp-own')).toBe('');
        delete window.ccLeagueCode;
    });
});

describe('fits a phone (#506 click-through)', () => {
    test('a long conference name gets its short form on the tab, full name elsewhere', () => {
        const m = model();
        m.seasonObj = Object.assign({}, m.seasonObj, { conference: 'Conference USA' });
        render(m);
        expect(txt('.sp-tab[data-tab="conference"]')).toBe('CUSA');
        expect(txt('.ft-rec .l')).toContain('Conference USA');
        m.seasonObj.conference = 'Big Ten';
        render(m);
        expect(txt('.sp-tab[data-tab="conference"]')).toBe('Big Ten');
    });
});

describe('ESPN news (public/team-news.js)', () => {
    const NEWS = fs.readFileSync(path.join(__dirname, '..', 'public', 'team-news.js'), 'utf8');
    const flush = () => new Promise(r => setTimeout(r, 0));
    const PV = {
        headline: 'Duke visits Georgia Tech', description: '', published: '2026-10-25T10:00:00.000Z', kind: 'preview',
        image: null, link: 'https://www.espn.com/pv', premium: false, eventId: '3'
    };
    // With fetch stubbed, team.js's own boot (window.onload) would run its
    // real loader against the stub and repaint the page under the test.
    beforeAll(() => { (0, eval)(NEWS); window.onload = null; });
    beforeEach(() => {
        Object.keys(window.ccTeamNews._loads).forEach(k => delete window.ccTeamNews._loads[k]);
        global.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [PV] }) }));
    });
    afterAll(() => { delete window.ccTeamNews; delete global.fetch; });

    test('News is the fifth tab, and five tabs get the tighter bar', () => {
        render(model());
        expect(txt('.sp-tabs .sp-tab')).toBe('Overview | Schedule | Stats | ACC | News');
        expect(document.querySelector('.sp-tabs').classList.contains('many')).toBe(true);
    });

    test('the next game (id 3) gets its own preview as a row under the Next up card', async () => {
        render(model());
        await flush();
        expect(global.fetch).toHaveBeenCalledWith('/teams/150/news', expect.any(Object));
        const row = document.querySelector('.sp-next-wrap.has-pv > a.sp-next-pv');
        expect(row.textContent).toContain('Duke visits Georgia Tech');
        expect(document.querySelector('.sp-next').getAttribute('href')).toBe('/game/3');
    });

    test('the News tab lists the headlines, without asking ESPN twice', async () => {
        render(model());
        await flush();
        tab('news');
        expect(txt('.ft-panel .sp-h')).toBe('Latest news');
        await flush();
        expect(document.querySelector('.ft-panel a.sp-news-row').getAttribute('href')).toBe('https://www.espn.com/pv');
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    test('season over (no next game) and News shut: ESPN is not asked', async () => {
        const m = model();
        m.schedule = m.schedule.filter(g => g.completed);
        render(m);
        await flush();
        expect(global.fetch).not.toHaveBeenCalled();
    });
});

describe('ownerPointsFor: the Captain share', () => {
    test('a captained penalised game shows undoubled and takes no share', () => {
        // +6 and −2 on the Captain: the bonus is 6 (the positive game only).
        const season = { weeklyScore: [{ week: 1, captainTeamId: DUKE, captainBonus: 6, scoreByTeam: [
            { teamId: DUKE, gameId: 1, score: 6 }, { teamId: DUKE, gameId: 2, score: -2 }] }] };
        expect(ownerPointsFor(season, DUKE, 'Duke')).toEqual({ points: { 1: 12, 2: -2 }, total: 10 });
    });
});
