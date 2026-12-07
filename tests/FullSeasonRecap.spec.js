const { buildFullSeasonRecap, buildFullSeasonSlides } = require('../modules/full-season-recap');

// Three managers, season 2026: two regular weeks, then the postseason (one
// folded entry: a bowl game 800 and a CFP game 900). Heading into the
// postseason B leads and A is 2nd; A's postseason carries A to 1st.
function fixture() {
    const A = {
        _id: 'a', seasons: [{
            season: 2026,
            teams: [
                { id: 1, school: 'Oregon', logos: ['o.png'] },
                { id: 2, school: 'Duke', logos: ['d.png'] }
            ],
            weeklyScore: [
                { week: 1, score: 43, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 100, score: 30 }, { team: 'Duke', teamId: 2, gameId: 101, score: 10 }], h2hResult: 'W', h2hBonus: 3 },
                { week: 2, score: 13, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 102, score: 5 }, { team: 'Duke', teamId: 2, gameId: 103, score: 5 }], h2hResult: 'L', captainTeamId: 1, captainBonus: 3 },
                { week: 1, season: 'postseason', score: 40, scoreByTeam: [
                    { team: 'Oregon', teamId: 1, gameId: 900, score: 25 },
                    { team: 'Duke', teamId: 2, gameId: 800, score: 15 }
                ] }
            ]
        }]
    };
    const B = {
        _id: 'b', seasons: [{
            season: 2026, teams: [{ id: 3, school: 'Iowa', logos: ['i.png'] }],
            weeklyScore: [
                { week: 1, score: 60, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 200, score: 60 }] },
                { week: 2, score: 10, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 201, score: 10 }] },
                { week: 1, season: 'postseason', score: 5, scoreByTeam: [{ team: 'Iowa', teamId: 3, gameId: 801, score: 5 }] }
            ]
        }]
    };
    const C = {
        _id: 'c', seasons: [{
            season: 2026, teams: [{ id: 4, school: 'Utah', logos: ['u.png'] }],
            weeklyScore: [
                { week: 1, score: 10, scoreByTeam: [{ team: 'Utah', teamId: 4, score: 10 }] },
                { week: 2, score: 10, scoreByTeam: [{ team: 'Utah', teamId: 4, score: 10 }] }
            ]
        }]
    };
    const bracket = {
        champion: { teamId: 1, school: 'Oregon' },
        games: [{ gameId: 900, round: 'championship' }]
    };
    return { A, B, C, users: [A, B, C], bracket };
}
const build = (who, over) => {
    const f = fixture();
    return buildFullSeasonRecap({ user: f[who], leagueUsers: f.users, season: 2026, bracket: f.bracket, ...(over || {}) });
};
const slide = (r, id) => r.slides.find(s => s.id === id);

describe('gate', () => {
    test('no bracket, or a bracket with no champion yet: not ready, no slides', () => {
        expect(build('A', { bracket: null })).toMatchObject({ ready: false, slides: [] });
        expect(build('A', { bracket: { games: [] } })).toMatchObject({ ready: false, slides: [] });
        expect(build('A', { bracket: { champion: {} } })).toMatchObject({ ready: false, slides: [] });
    });
    test('a manager with no season gets nothing', () => {
        const f = fixture();
        const r = buildFullSeasonRecap({ user: { _id: 'z', seasons: [] }, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(r.ready).toBe(false);
    });
    test('a season nobody scored in gets nothing', () => {
        const u = { _id: 'z', seasons: [{ season: 2026, teams: [], weeklyScore: [{ week: 1, score: 0 }] }] };
        expect(buildFullSeasonRecap({ user: u, leagueUsers: [u], season: 2026, bracket: fixture().bracket }).ready).toBe(false);
    });
});

describe('the whole season', () => {
    test('total and final standing include the postseason', () => {
        const r = build('A');
        expect(r.ready).toBe(true);
        expect(r.total).toBe(96);           // 43 + 13 + 40
        expect(r.rank).toBe(1);             // B finishes on 75
        expect(r.leadGap).toBe(21);
        expect(slide(r, 'hook')).toMatchObject({ kicker: 'Season Recap', title: '2026 season', big: '96' });
        expect(slide(r, 'rank')).toMatchObject({ title: 'League champion', big: '1st', sub: 'won it by 21 pts', tone: 'good' });
    });

    test('not first: the gap to 1st', () => {
        expect(slide(build('B'), 'rank')).toMatchObject({ title: 'Where you finished', big: '2nd', sub: '21 pts back of 1st' });
    });

    test('the postseason swing: place heading in → place at the end', () => {
        const r = build('A');
        expect(r.swing).toMatchObject({ from: 2, to: 1, points: 40, leagueHigh: true });
        expect(slide(r, 'swing')).toMatchObject({ kicker: 'The postseason', title: 'You climbed', big: '2nd → 1st', tone: 'good' });
        expect(slide(r, 'swing').sub).toBe('+40 pts from bowls and the CFP, the most in the league');
        expect(slide(build('B'), 'swing')).toMatchObject({ title: 'You slipped', big: '1st → 2nd', tone: 'bad', sub: '+5 pts from bowls and the CFP' });
        expect(slide(build('C'), 'swing')).toMatchObject({ title: 'You held your spot', big: '3rd' });
    });

    test('no postseason played in the league: no swing slide', () => {
        const f = fixture();
        const strip = (u) => { u.seasons[0].weeklyScore = u.seasons[0].weeklyScore.filter(e => e.season !== 'postseason'); };
        f.users.forEach(strip);
        const r = buildFullSeasonRecap({ user: f.A, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(r.swing).toBeNull();
        expect(slide(r, 'swing')).toBeUndefined();
        expect(slide(r, 'postmvp')).toBeUndefined();
    });

    test('postseason MVP, with its CFP share read off the bracket game ids', () => {
        const r = build('A');
        expect(r.postMvp).toMatchObject({ school: 'Oregon', score: 25, cfp: 25, logo: 'o.png' });
        expect(slide(r, 'postmvp')).toMatchObject({ kicker: 'Postseason MVP', title: 'Oregon', big: '25', sub: 'all of it in the CFP' });
        // Iowa only played a bowl.
        expect(slide(build('B'), 'postmvp').sub).toBe('from its bowl game');
    });

    test('a postseason MVP split between a bowl and the CFP says how much was CFP', () => {
        const f = fixture();
        f.bracket.games.push({ gameId: 800, round: 'first_round' });
        f.A.seasons[0].weeklyScore[2].scoreByTeam.push({ team: 'Oregon', teamId: 1, gameId: 799, score: 5 });
        const r = buildFullSeasonRecap({ user: f.A, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(slide(r, 'postmvp')).toMatchObject({ big: '30', sub: '25 of it in the CFP' });
    });

    test('season MVP over everything, share of roster points', () => {
        const r = build('A');
        // Oregon 30 + 5 + 25 = 60 of 90 roster points (96 less 3 H2H, 3 Captain).
        expect(slide(r, 'mvp')).toMatchObject({ title: 'Oregon', big: '60', sub: '67% of your points' });
    });

    test('best week is a regular week, on roster points', () => {
        const r = build('A');
        expect(slide(r, 'bestweek')).toMatchObject({ title: 'Week 1', big: '40', sub: 'your biggest week of the year' });
        expect(slide(build('B'), 'bestweek')).toMatchObject({ title: 'Week 1', big: '60', sub: 'the best single week in the league all season' });
    });

    test('a bigger postseason never counts as the best week', () => {
        const f = fixture();
        f.A.seasons[0].weeklyScore[2].scoreByTeam[0].score = 60;   // postseason now 75 roster points
        f.A.seasons[0].weeklyScore[2].score = 75;
        const r = buildFullSeasonRecap({ user: f.A, leagueUsers: f.users, season: 2026, bracket: f.bracket });
        expect(slide(r, 'bestweek')).toMatchObject({ title: 'Week 1', big: '40' });
    });

    test('H2H and Captain only where the league plays them', () => {
        const r = build('A');
        expect(slide(r, 'h2h')).toMatchObject({ big: '1-1', sub: '+3 bonus pts', tone: 'neutral' });
        expect(slide(r, 'captain')).toMatchObject({ big: '+3', sub: 'best call: Oregon, Week 2 (+3)' });
        const b = build('B');
        expect(slide(b, 'h2h')).toBeUndefined();
        expect(slide(b, 'captain')).toBeUndefined();
    });

    test('the last slide is the national champion, with the Hall of Fame link', () => {
        const a = build('A');
        const last = a.slides[a.slides.length - 1];
        expect(last).toMatchObject({ id: 'champion', title: 'Oregon', logo: 'o.png', tone: 'good', cta: { href: '/hall-of-fame' } });
        expect(last.text).toBe('They were on your roster. See you in 2027.');
        const b = build('B', { championLogo: 'champ.png' });
        const lastB = b.slides[b.slides.length - 1];
        expect(lastB).toMatchObject({ id: 'champion', title: 'Oregon', logo: 'champ.png', tone: 'neutral' });
        expect(lastB.text).toBe("That's a wrap on the year. See you in 2027.");
    });
});

describe('slides', () => {
    test('a tie at the top and an H2H losing record', () => {
        const s = buildFullSeasonSlides({
            season: 2026, total: 10, rank: 1, rankTie: true, leaderGap: 0, leadGap: null,
            swing: { from: 1, fromTie: true, to: 1, toTie: true, points: 0 },
            h2h: { win: 1, loss: 3, tie: 1, bonus: 3 },
            captain: { bonus: 2, best: null },
            champion: { school: 'X', logo: null, onRoster: false }
        });
        const by = (id) => s.find(x => x.id === id);
        expect(by('rank')).toMatchObject({ title: 'Where you finished', big: 'T-1st', sub: 'tied at the top' });
        expect(by('swing')).toMatchObject({ big: 'T-1st', tone: 'neutral' });
        expect(by('h2h')).toMatchObject({ big: '1-3-1', tone: 'bad' });
        expect(by('captain').sub).toBe('extra points from your Captain');
    });
});
