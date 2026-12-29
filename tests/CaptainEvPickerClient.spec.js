/**
 * @jest-environment jsdom
 *
 * The football Captain picker (public/userHome.js hydrateCaptain) with the
 * expected-value numbers from GET /users/me/captain (modules/captain-ev.js):
 * each team shows what a win pays as Captain, its chance of winning and the
 * expected bonus; the best bet is tagged; the default is named.
 */

const fs = require('fs');
const path = require('path');

function load() {
    const node = new Proxy(function () { return node; }, {
        get(t, k) { return k === 'length' ? 0 : node; },
        apply() { return node; }
    });
    global.$ = window.$ = function () { return node; };
    (0, eval)(fs.readFileSync(path.join(__dirname, '..', 'public', 'h2h-card.js'), 'utf8'));
    (0, eval)(fs.readFileSync(path.join(__dirname, '..', 'public', 'userHome.js'), 'utf8'));
}

const STATE = {
    season: 2027, week: 2, locked: false, teamId: null,
    lockAt: '2099-09-11T16:00:00.000Z',
    autoTeamId: 1, bestTeamId: 1,
    slate: [
        { teamId: 1, expected: 4.8, games: [{ gameId: 10, opp: 'OPA', oppRank: null, ha: 'vs', kickoff: '2099-09-11T16:00:00.000Z', winValue: 6, winProb: 0.8 }] },
        { teamId: 2, expected: 1.8, games: [{ gameId: 11, opp: 'OPB', oppRank: 9, ha: '@', kickoff: '2099-09-11T23:00:00.000Z', winValue: 6, winProb: 0.3 }] },
        { teamId: 3, expected: 0, games: [] }
    ]
};
const USER = {
    _id: 'u1', league: 'graham-league', firstName: 'Ann',
    seasons: [{ season: 2027, teams: [
        { id: 1, school: 'Oregon', logos: [] },
        { id: 2, school: 'USC', logos: [] },
        { id: 3, school: 'Idle U', logos: [] }
    ], weeklyScore: [] }]
};

function mount(state) {
    global.fetch = jest.fn(url => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).startsWith('/scoring-config') ? { engagement: { captainEnabled: true } } : state)
    }));
}

beforeEach(() => {
    document.body.innerHTML = '<button id="uh-tile-captain"><span id="uh-glance-captain"></span></button>';
    load();
    window.currentUserId = () => 'u1';
    global.ccLogo = window.ccLogo = () => '';
    global.currentUserId = window.currentUserId;
});

const tile = (body, id) => body.querySelector(`.captain-team[data-team="${id}"]`).textContent.replace(/\s+/g, ' ');

test('each team shows the win value, its chance and the expected bonus; the best bet is tagged', async () => {
    mount(STATE);
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);

    expect(tile(body, 1)).toContain('+6 if won');
    expect(tile(body, 1)).toContain('80% · ≈ +4.8 expected');
    expect(tile(body, 2)).toContain('30% · ≈ +1.8 expected');
    expect(body.querySelectorAll('.cap-best')).toHaveLength(1);
    expect(body.querySelector('.captain-team[data-team="1"] .cap-best')).not.toBeNull();
    // A team with nothing to play for shows no number at all.
    expect(tile(body, 3)).toContain('No game this week');
    expect(tile(body, 3)).not.toContain('expected');
    // The default is named.
    expect(body.textContent.replace(/\s+/g, ' ')).toContain('so Oregon goes in by default');
});

test('no numbers from the server: the picker reads as before', async () => {
    mount(Object.assign({}, STATE, { bestTeamId: null, slate: STATE.slate.map(s => ({ teamId: s.teamId, games: s.games.map(g => ({ gameId: g.gameId, opp: g.opp, ha: g.ha, kickoff: g.kickoff })) })) }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    expect(body.querySelectorAll('.cap-ev, .cap-best, .cap-up')).toHaveLength(0);
});
