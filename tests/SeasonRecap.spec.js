const { buildSeasonRecap } = require('../modules/season-recap');

// Three managers, season 2026, three regular weeks plus a bowl week. A leads
// after week 1, falls to 2nd, and finishes 1st. Oregon (A) and Iowa (B) are
// in the CFP field; Duke is not.
function fixture() {
    const A = {
        _id: 'a', seasons: [{
            season: 2026,
            teams: [
                { id: 1, school: 'Oregon', logos: ['o1.png', 'o2.png'] },
                { id: 2, school: 'Duke', logos: ['d.png'] }
            ],
            weeklyScore: [
                { week: 1, score: 43, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 100, score: 30 }, { team: 'Duke', teamId: 2, gameId: 101, score: 10 }], h2hResult: 'W', h2hBonus: 3 },
                { week: 2, score: 13, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 102, score: 5 }, { team: 'Duke', teamId: 2, gameId: 103, score: 5 }], h2hResult: 'L', captainTeamId: 1, captainBonus: 3 },
                { week: 3, score: 63, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 104, score: 50 }, { team: 'Duke', teamId: 2, gameId: 105, score: 10 }], h2hResult: 'W', h2hBonus: 3 },
                // A bowl: not the regular season, must not count anywhere.
                { week: 1, season: 'postseason', score: 500, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 900, score: 500 }] }
            ]
        }]
    };
    const B = {
        _id: 'b', seasons: [{
            season: 2026, teams: [{ id: 3, school: 'Iowa', logos: ['i.png'] }],
            weeklyScore: [
                { week: 1, score: 20, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 200, score: 20 }] },
                { week: 2, score: 50, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 201, score: 50 }] },
                { week: 3, score: 10, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 202, score: 10 }] }
            ]
        }]
    };
    const C = {
        _id: 'c', seasons: [{
            season: 2026, teams: [{ id: 4, school: 'Utah', logos: ['u.png'] }],
            weeklyScore: [
                { week: 1, score: 10, scoreByTeam: [{ team: 'Utah', teamId: 4, score: 10 }] },
                { week: 2, score: 10, scoreByTeam: [{ team: 'Utah', teamId: 4, score: 10 }] },
                { week: 3, score: 10, scoreByTeam: [{ team: 'Utah', teamId: 4, score: 10 }] }
            ]
        }]
    };
    const bracket = { participants: [
        { teamId: 3, school: 'Iowa', seed: 9 },
        { teamId: 1, school: 'Oregon', seed: 2, firstRoundBye: true },
        { teamId: 99, school: 'Georgia', seed: 1, firstRoundBye: true }
    ] };
    return { A, B, C, users: [A, B, C], bracket };
}

const build = (over) => {
    const f = fixture();
    return buildSeasonRecap(Object.assign({ user: f.A, leagueUsers: f.users, season: 2026, bracket: f.bracket }, over));
};

describe('buildSeasonRecap readiness', () => {
    test('not ready without a stored bracket: no slides, nothing to show', () => {
        const r = build({ bracket: null });
        expect(r.ready).toBe(false);
        expect(r.slides).toEqual([]);
    });
    test('not ready with an empty field', () => {
        expect(build({ bracket: { participants: [] } }).ready).toBe(false);
    });
    test('not ready for a manager with no season', () => {
        const f = fixture();
        expect(build({ user: { _id: 'z', seasons: [] }, leagueUsers: f.users }).ready).toBe(false);
    });
});

describe('buildSeasonRecap numbers', () => {
    test('total and rank use stored scores over regular weeks only (no bowl)', () => {
        const r = build();
        expect(r.ready).toBe(true);
        expect(r.weeks).toBe(3);
        expect(r.total).toBe(119);         // 43 + 13 + 63, not the 500-pt bowl
        expect(r.rank).toBe(1);
        expect(r.leadGap).toBe(39);        // B has 80
    });

    test('the ride counts weeks at No. 1 and the low point', () => {
        const r = build();
        expect(r.weeksAtTop).toBe(2);      // after weeks 1 and 3
        expect(r.worst).toMatchObject({ rank: 2, week: 2 });
    });

    test('best week is the base score and knows when it was the league high', () => {
        const r = build();
        expect(r.bestWeek).toMatchObject({ label: 'Week 3', score: 60, leagueHigh: true });   // 63 - 3 H2H bonus
    });

    test('roster points leave the Captain bonus out, so the MVP share adds up', () => {
        const r = build();
        // Roster points 40 + 10 + 60 = 110 (week 2's 13 holds a 3-pt Captain
        // bonus); Oregon scored 85 of them.
        expect(r.mvpShare).toBe(77);
    });

    test('MVP and bust are season sums per team, bowl excluded', () => {
        const r = build();
        expect(r.mvp).toMatchObject({ school: 'Oregon', score: 85, logo: 'o2.png' });
        expect(r.bust).toMatchObject({ school: 'Duke', score: 25 });
    });

    test('H2H record and Captain bonus come off the weekly rows', () => {
        const r = build();
        expect(r.h2h).toEqual({ win: 2, loss: 1, tie: 0, bonus: 6 });
        expect(r.captain).toMatchObject({ bonus: 3, best: { school: 'Oregon', week: 'Week 2', bonus: 3 } });
    });

    test('a league without the modes gets no H2H or Captain slide', () => {
        const f = fixture();
        const r = buildSeasonRecap({ user: f.B, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(r.h2h).toBeNull();
        expect(r.captain).toBeNull();
        const ids = r.slides.map(s => s.id);
        expect(ids).not.toContain('h2h');
        expect(ids).not.toContain('captain');
    });

    test('a trailing manager is told how far back of 1st', () => {
        const f = fixture();
        const r = buildSeasonRecap({ user: f.B, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(r.rank).toBe(2);
        expect(r.slides.find(s => s.id === 'rank').sub).toBe('39 pts back of 1st');
        // Bowls score too: the standing is framed as the postseason, not the playoff.
        expect(r.slides.find(s => s.id === 'rank').kicker).toBe('Heading into the postseason');
    });

    test('the upset of the year is the biggest underdog win on the roster', () => {
        const upsetByGameId = {
            100: { winner: 'Oregon', loser: 'Ohio State', loserRank: 3, margin: 4 },
            104: { winner: 'Oregon', loser: 'USC', loserRank: null, margin: 9.5 },
            200: { winner: 'Iowa', loser: 'Michigan', margin: 20 }       // not A's
        };
        const r = build({ upsetByGameId });
        expect(r.upset).toMatchObject({ team: 'Oregon', loser: 'USC', margin: 9.5, week: 'Week 3' });
    });
});

describe('buildSeasonRecap slides', () => {
    test('opens on the Regular Season Recap and ends on the CFP bracket', () => {
        const { slides } = build();
        expect(slides[0]).toMatchObject({ id: 'hook', kicker: 'Regular Season Recap', big: '119' });
        const last = slides[slides.length - 1];
        expect(last.id).toBe('cfp');
        expect(last.cta).toEqual({ href: '/cfp-bracket', label: 'See the CFP bracket →' });
        expect(slides.filter(s => s.cta)).toHaveLength(1);
    });

    test('the CFP slide names my teams in the field, by seed, with byes', () => {
        const last = build().slides.slice(-1)[0];
        expect(last.title).toBe('1 team in the field');
        expect(last.sub).toBe('No. 2 Oregon (bye)');
        expect(last.logos).toEqual(['o2.png']);
    });

    test('no teams in the field still ends on the bracket link', () => {
        const f = fixture();
        const r = buildSeasonRecap({ user: f.C, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        const last = r.slides.slice(-1)[0];
        expect(last.title).toBe('No teams in the field');
        expect(last.text).toContain('None of your teams made the 3');
        expect(last.cta.href).toBe('/cfp-bracket');
    });
});
