/**
 * @jest-environment jsdom
 *
 * The Captain picker (public/userHome.js hydrateCaptain) fed a BASKETBALL
 * state from GET /users/me/captain: most tip-offs are TBD, so the server names
 * the teams that close the pick and the slate carries each game's day; the
 * verb is "tips off"; and once a week locks the picker has already moved to
 * the next one, with a line saying what the locked week carries.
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
    season: 2027, sport: 'basketball', week: 2, locked: false, teamId: null,
    // Midnight Eastern on Mon 9 Nov 2026 — a TBD tip.
    lockAt: '2026-11-09T05:00:00.000Z',
    lockTeamIds: [1],
    autoTeamId: 1,
    current: { week: 1, teamId: null, autoTeamId: 2 },
    slate: [
        { teamId: 1, games: [{ gameId: 10, opp: 'OPP', oppRank: 12, ha: 'vs', kickoff: null, day: '2026-11-09T05:00:00.000Z' }] },
        { teamId: 2, games: [
            { gameId: 11, opp: 'AAA', oppRank: null, ha: '@', kickoff: '2026-11-12T00:30:00.000Z', day: '2026-11-12T00:30:00.000Z' },
            { gameId: 12, opp: 'BBB', oppRank: null, ha: 'vs', kickoff: null, day: '2026-11-14T05:00:00.000Z' }
        ] }
    ]
};
const USER = {
    _id: 'u1', league: 'hoops-league', firstName: 'Ann',
    seasons: [{ season: 2027, teams: [
        { id: 1, school: 'Hoops One', logos: [] },
        { id: 2, school: 'Hoops Two', logos: [] }
    ], weeklyScore: [] }]
};

beforeEach(() => {
    document.body.innerHTML = '<button id="uh-tile-captain"><span id="uh-glance-captain"></span></button>';
    load();
    window.currentUserId = () => 'u1';
    global.ccLogo = window.ccLogo = () => '';
    global.currentUserId = window.currentUserId;
    global.fetch = jest.fn(url => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } }
            : STATE)
    }));
});

test('the basketball picker names the tip-off, the TBD days and the locked week', async () => {
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const text = body.textContent.replace(/\s+/g, ' ');

    expect(text).toContain('Pick your 2× for Week 2');
    // One status card: the week's Captain (here the default) and its lock.
    // A TBD lock is the start of the Eastern game day, not a tip, and says so.
    const card = body.querySelector('.cap-status').textContent.replace(/\s+/g, ' ');
    expect(card).toContain('Week 2 Captain · default');
    expect(card).toContain('Hoops One');
    expect(card).toContain('Locks Sun 11:00 PM CT · midnight ET, tip time TBD');
    expect(text).not.toContain('tips off');
    expect(text).not.toContain('kick');
    // The untimed games say which day they are, in EASTERN time: the lock
    // instant is 23:00 Sunday in Central.
    expect(text).toContain('vs #12 OPP · Mon · TBD');
    expect(text).toContain('vs BBB · Sat · TBD');
    expect(text).toContain('Week 1 locked · Hoops Two 2× (default)');
    expect(fetch).toHaveBeenCalledWith('/users/me/captain?season=2027', expect.anything());
});

test('a firm basketball tip-off still reads "when … tips off"', async () => {
    const firm = Object.assign({}, STATE, { slate: [
        { teamId: 1, games: [{ gameId: 10, opp: 'OPP', oppRank: 12, ha: 'vs', kickoff: STATE.lockAt, day: STATE.lockAt }] }
    ] });
    global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
        ? { engagement: { captainEnabled: true } } : firm) }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const text = body.querySelector('.cap-status').textContent.replace(/\s+/g, ' ');
    // The lock is the Captain's own tip, so the card needs no "when …".
    expect(text).toContain('Locks Sun 11:00 PM CT');
    expect(text).not.toContain('TBD');
    expect(text).not.toContain('when Hoops One');
});

test("football's state renders as before: no locked-week line, kicks off", async () => {
    const football = Object.assign({}, STATE, { sport: undefined, lockTeamIds: undefined, current: undefined,
        slate: [{ teamId: 1, games: [{ gameId: 10, opp: 'OPP', ha: 'vs', kickoff: STATE.lockAt }] }] });
    global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
        ? { engagement: { captainEnabled: true } } : football) }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const text = body.textContent.replace(/\s+/g, ' ');
    expect(text).toContain('when Hoops One kicks off');
    expect(text).not.toContain('is locked ·');
});

test('a locked basketball week names its default instead of "your best team"', async () => {
    const locked = Object.assign({}, STATE, { locked: true, current: undefined, autoTeamId: 2 });
    global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
        ? { engagement: { captainEnabled: true } } : locked) }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const text = body.textContent.replace(/\s+/g, ' ');
    expect(text).toContain('No pick, so Hoops Two doubles by default.');
    expect(text).not.toContain('your best team auto-doubles');
});

test('uhTbdDay falls back to a bare TBD', () => {
    expect(uhTbdDay(null)).toBe('TBD');
    expect(uhTbdDay('nope')).toBe('TBD');
});

test('each game carries its quadrant, and each team what its week pays as Captain', async () => {
    const withQ = JSON.parse(JSON.stringify(STATE));
    withQ.slate[0].games[0] = Object.assign(withQ.slate[0].games[0], { quadrant: 1, quadrantRank: 20, winValue: 10 });
    Object.assign(withQ.slate[1].games[0], { quadrant: 2, quadrantRank: 90, winValue: 6 });
    Object.assign(withQ.slate[1].games[1], { quadrant: 4, quadrantRank: 300, winValue: 0 });
    global.fetch = jest.fn(url => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).startsWith('/scoring-config') ? { engagement: { captainEnabled: true } } : withQ)
    }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const [one, two] = [...body.querySelectorAll('.captain-team')];
    expect([...one.querySelectorAll('.cap-q')].map(e => e.textContent)).toEqual(['Q1']);
    expect(one.querySelector('.cap-q').getAttribute('title')).toContain('#20');
    expect(one.querySelector('.cap-up').textContent).toBe('+10 if won');
    // Two games: both chips, and the week's total.
    expect([...two.querySelectorAll('.cap-q')].map(e => e.textContent)).toEqual(['Q2', 'Q4']);
    expect(two.querySelector('.cap-up').textContent).toBe('+6 if both won');
    // A league with the penalty off sends no lossValue: nothing about losses.
    expect(body.querySelector('.cap-down')).toBeNull();
});

test('with the Q4 penalty on, a card shows what losing out costs, undoubled', async () => {
    const withQ = JSON.parse(JSON.stringify(STATE));
    Object.assign(withQ.slate[0].games[0], { quadrant: 1, winValue: 10, lossValue: 0 });
    Object.assign(withQ.slate[1].games[0], { quadrant: 4, winValue: 0, lossValue: -2 });
    Object.assign(withQ.slate[1].games[1], { quadrant: 4, winValue: 0, lossValue: -2 });
    global.fetch = jest.fn(url => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).startsWith('/scoring-config') ? { engagement: { captainEnabled: true } } : withQ)
    }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const [one, two] = [...body.querySelectorAll('.captain-team')];
    expect(one.querySelector('.cap-pay').textContent).toBe('+10 if won no loss penalty');
    expect(two.querySelector('.cap-up').textContent).toBe('+0 if both won');
    expect(two.querySelector('.cap-down').textContent).toBe('−4 if both lost');
});

test('"no loss penalty" only when every game\'s quadrant is known', async () => {
    const withQ = JSON.parse(JSON.stringify(STATE));
    // Team two: a Q1, and an opponent not rated yet (no quadrant, no values).
    Object.assign(withQ.slate[1].games[0], { quadrant: 1, winValue: 10, lossValue: 0 });
    global.fetch = jest.fn(url => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(String(url).startsWith('/scoring-config') ? { engagement: { captainEnabled: true } } : withQ)
    }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    const two = body.querySelectorAll('.captain-team')[1];
    expect(two.querySelector('.cap-pay').textContent).toBe('+10 if won');
});

test('a slate without quadrants (football, or a failed read) shows neither', async () => {
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    expect(body.querySelector('.cap-q')).toBeNull();
    expect(body.querySelector('.cap-up')).toBeNull();
});

// #637: the picker's basics, from a new-user walkthrough on opening day.
describe('picker basics (#637)', () => {
    test('says how a pick saves and clears, right under the heading', async () => {
        await hydrateCaptain(USER, '2027');
        const body = document.createElement('div');
        uhDrawer.captain(body);
        expect(body.querySelector('.cap-how').textContent).toBe('Tap a team to make it your Captain. It saves right away; tap it again to clear.');
    });

    test('a locked week has nothing to tap, so no hint', async () => {
        const locked = Object.assign({}, STATE, { locked: true, current: undefined });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : locked) }));
        await hydrateCaptain(USER, '2027');
        const body = document.createElement('div');
        uhDrawer.captain(body);
        expect(body.textContent).not.toContain('Tap a team');
    });

    test('no roster-wide "play twice" line; the per-card chip carries the count', async () => {
        const three = JSON.parse(JSON.stringify(STATE));
        three.slate[1].games.push({ gameId: 13, opp: 'CCC', oppRank: null, ha: 'vs', kickoff: null, day: '2026-11-15T05:00:00.000Z' });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : three) }));
        await hydrateCaptain(USER, '2027');
        const body = document.createElement('div');
        uhDrawer.captain(body);
        expect(body.textContent).not.toContain('play twice');
        expect(body.textContent).not.toContain('doubles both');
        expect(body.querySelectorAll('.captain-team')[1].querySelector('.cap-2g').textContent).toBe('3 games');
    });

    test('the tile glance names the Captain without a link out of the tile', async () => {
        const picked = Object.assign({}, STATE, { teamId: 2, autoTeamId: null });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : picked) }));
        await hydrateCaptain(USER, '2027');
        const glance = document.getElementById('uh-glance-captain');
        expect(glance.textContent).toContain('Hoops Two');
        expect(glance.querySelector('a')).toBeNull();
        expect(document.querySelector('#uh-tile-captain a')).toBeNull();
    });
});

describe('the per-team lock', () => {
    // Monday's game (team 1) has played; team 2 is the Captain and plays
    // later. Week 3 is open too, not started.
    const OPEN = Object.assign({}, STATE, {
        week: 2, started: true, teamId: 2, autoTeamId: null, current: undefined,
        lockAt: '2026-11-12T00:30:00.000Z', lockTeamIds: [2], openWeeks: [2, 3],
        slate: [
            Object.assign({}, STATE.slate[0], { played: true }),
            Object.assign({}, STATE.slate[1], { played: false })
        ]
    });
    // The page's own boot (getUser) runs on load; give it a target that
    // ends quietly, so awaiting the picker's re-read doesn't trip on it.
    beforeEach(() => { window.ccUserHomeTarget = { resolve: () => ({ id: null }), errorHtml: () => '' }; });
    const serve = (byUrl) => {
        global.fetch = jest.fn((url, opts) => Promise.resolve({
            ok: true, status: 200,
            json: () => Promise.resolve(String(url).startsWith('/scoring-config')
                ? { engagement: { captainEnabled: true } } : byUrl(String(url), opts))
        }));
    };
    const open = async () => {
        await hydrateCaptain(USER, '2027');
        const body = document.createElement('div');
        uhDrawer.captain(body);
        return body;
    };

    test("a team that has played is greyed out and can't be tapped; the lock names the Captain", async () => {
        serve(() => OPEN);
        const body = await open();
        const one = body.querySelector('.captain-team[data-team="1"]');
        expect(one.disabled).toBe(true);
        expect(one.classList.contains('is-played')).toBe(true);
        expect(one.textContent).toContain('Played');
        expect(body.querySelector('.captain-team[data-team="2"]').disabled).toBe(false);
        const text = body.textContent.replace(/\s+/g, ' ');
        const card = body.querySelector('.cap-status').textContent.replace(/\s+/g, ' ');
        expect(card).toContain('Week 2 Captain');
        expect(card).not.toContain('default');
        expect(card).toContain('Hoops Two');
        expect(text).toContain('hasn’t played yet');
        expect(text).not.toContain('Tap it again to clear');
    });

    test('after the first tip, tapping the Captain does not clear it', async () => {
        window.ccToast = { error: jest.fn(), success: jest.fn() };
        serve(() => OPEN);
        const body = await open();
        // The refusal is synchronous: nothing is sent.
        body.querySelector('.captain-team[data-team="2"]').click();
        expect(fetch.mock.calls.some(c => c[1] && c[1].method === 'PATCH')).toBe(false);
        expect(window.ccToast.error).toHaveBeenCalled();
    });

    test('two open weeks get tabs, and a tab loads that week', async () => {
        const week3 = Object.assign({}, OPEN, { week: 3, started: false, teamId: null, autoTeamId: 1,
            slate: OPEN.slate.map(x => Object.assign({}, x, { played: false })) });
        serve(url => url.includes('week=3') ? week3 : OPEN);
        const body = await open();
        const tabs = [...body.querySelectorAll('.cap-week')].map(b => b.textContent);
        expect(tabs).toEqual(['Week 2', 'Week 3']);
        body.querySelector('.cap-week[data-week="3"]').click();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
        expect(fetch).toHaveBeenCalledWith('/users/me/captain?season=2027&week=3', expect.anything());
        expect(body.textContent).toContain('Pick your 2× for Week 3');
        expect(body.querySelector('.captain-team[data-team="1"]').disabled).toBe(false);
    });
});

describe('the one-time rule notice', () => {
    beforeEach(() => {
        window.ccUserHomeTarget = { resolve: () => ({ id: null }), errorHtml: () => '' };
        window.localStorage.clear();
        document.querySelectorAll('.recap-popup-backdrop').forEach(el => el.remove());
    });

    test('a basketball picker shows it once, then never again', async () => {
        await hydrateCaptain(USER, '2027');
        const n = document.querySelector('.cap-notice');
        expect(n).not.toBeNull();
        expect(n.textContent).toContain('hasn’t played yet');
        expect(n.textContent).toContain('best average points per game');
        expect(n.textContent).not.toContain('Your default for');   // STATE carries no defaultTeamId
        n.querySelector('[data-act="close"]').click();
        expect(document.querySelector('.cap-notice')).toBeNull();
        await hydrateCaptain(USER, '2027');
        expect(document.querySelector('.cap-notice')).toBeNull();
    });

    test('"Open Captain" closes it and opens the picker', async () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="uh-scrim"></div><div id="uh-drawer" hidden>'
            + '<h2 id="uh-drawer-title"></h2><button id="uh-drawer-close"></button><div id="uh-drawer-body"></div></div>');
        global.requestAnimationFrame = window.requestAnimationFrame = (f) => f();
        await hydrateCaptain(USER, '2027');
        document.querySelector('.cap-notice [data-act="open"]').click();
        expect(document.querySelector('.cap-notice')).toBeNull();
        expect(document.getElementById('uh-drawer').hidden).toBe(false);
        expect(document.getElementById('uh-drawer-body').textContent).toContain('Pick your 2×');
    });

    test("names the manager's default for the week on offer, and a pick that replaces it", async () => {
        const withDefault = Object.assign({}, STATE, { defaultTeamId: 1, teamId: 2 });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : withDefault) }));
        await hydrateCaptain(USER, '2027');
        const text = document.querySelector('.cap-notice-mine').textContent.replace(/\s+/g, ' ');
        expect(text).toContain('Your default for Week 2 right now: Hoops One');
        expect(text).toContain('You’ve picked Hoops Two, which replaces it.');
    });

    test('a locked week names no default', async () => {
        const locked = Object.assign({}, STATE, { defaultTeamId: 1, locked: true, current: undefined });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : locked) }));
        await hydrateCaptain(USER, '2027');
        expect(document.querySelector('.cap-notice')).not.toBeNull();
        expect(document.querySelector('.cap-notice-mine')).toBeNull();
    });

    test('football never sees it', async () => {
        const football = Object.assign({}, STATE, { sport: undefined, lockTeamIds: undefined, current: undefined });
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
            ? { engagement: { captainEnabled: true } } : football) }));
        await hydrateCaptain(USER, '2027');
        expect(document.querySelector('.cap-notice')).toBeNull();
    });
});

test("a Captain with no game: the card says whose tip-off locks it", async () => {
    const st = Object.assign({}, STATE, { teamId: 2, autoTeamId: null, lockTeamIds: [1],
        slate: [STATE.slate[0], { teamId: 2, games: [] }] });
    global.fetch = jest.fn(url => Promise.resolve({ ok: true, json: () => Promise.resolve(String(url).startsWith('/scoring-config')
        ? { engagement: { captainEnabled: true } } : st) }));
    await hydrateCaptain(USER, '2027');
    const body = document.createElement('div');
    uhDrawer.captain(body);
    expect(body.querySelector('.cap-status').textContent).toContain('when Hoops One tips off');
});
