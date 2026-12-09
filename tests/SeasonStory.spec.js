const { buildSeasonStory, shortBowlName, banquet, inkOn, hex, displayName } = require('../modules/season-story');

// Three managers, season 2026, three teams each so every regular week is a
// "core" week. Week 3 is conference-championship week: one team apiece, so it
// is not a full week and never counts toward best/worst, bars or nemesis.
const wk = (week, rows, extra) => ({
    week, score: rows.reduce((s, r) => s + r[2], 0) + ((extra && extra.captainBonus) || 0),
    scoreByTeam: rows.map(([team, teamId, score]) => ({ team, teamId, score })), ...(extra || {})
});
function fixture() {
    const me = {
        _id: 'me', firstName: 'Ann', lastName: 'Lee', seasons: [{
            season: 2026, franchiseName: 'Lee Side',
            teams: [{ id: 1, school: 'Oregon', color: '#154733', mascot: 'Ducks' }, { id: 2, school: 'Duke' }, { id: 3, school: 'Utah' }],
            weeklyScore: [
                // Captain Oregon: top scorer (hit).
                wk(1, [['Oregon', 1, 20], ['Duke', 2, 5], ['Utah', 3, 5]], { captainTeamId: 1, captainBonus: 20 }),
                // Captain Duke: Utah outscored it by 12 (miss).
                wk(2, [['Oregon', 1, 4], ['Duke', 2, 2], ['Utah', 3, 14]], { captainTeamId: 2, captainBonus: 2 }),
                wk(3, [['Oregon', 1, 1]]),
                { week: 1, season: 'postseason', score: 30, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 900, score: 30 }] }
            ]
        }]
    };
    const b = {
        _id: 'b', firstName: 'Bo', lastName: 'Ray', seasons: [{
            season: 2026, teams: [{ id: 4 }, { id: 5 }, { id: 6 }],
            weeklyScore: [
                wk(1, [['Iowa', 4, 40], ['Ohio State', 5, 10], ['Army', 6, 5]]),
                wk(2, [['Iowa', 4, 30], ['Ohio State', 5, 2], ['Army', 6, 2]]),
                wk(3, [['Iowa', 4, 3]])
            ]
        }]
    };
    const c = {
        _id: 'c', firstName: 'Cy', lastName: 'Fox', seasons: [{
            season: 2026, teams: [{ id: 7 }, { id: 8 }, { id: 9 }],
            weeklyScore: [
                wk(1, [['Navy', 7, 4], ['Rice', 8, 4], ['Tulane', 9, 4]]),
                wk(2, [['Navy', 7, 4], ['Rice', 8, 4], ['Tulane', 9, 4]]),
                wk(3, [['Navy', 7, 1]])
            ]
        }]
    };
    const recap = {
        ready: true, total: 103, rank: 1, rankTie: false, leaderGap: null, leadGap: 11,
        swing: { from: 2, fromTie: false, to: 1, toTie: false, points: 30, leagueHigh: true },
        mvp: { school: 'Oregon', score: 55 }, mvpShare: 49,
        postMvp: { school: 'Oregon', score: 30, cfp: 30 },
        bestWeek: { label: 'Week 1', score: 30, leagueHigh: false },
        captain: { bonus: 22 },
        champion: { school: 'Oregon', logo: 'o.png' }
    };
    const draft = {
        totalRounds: 3, picks: [
            { userId: 'me', round: 1, overall: 1, team: { id: 2, school: 'Duke' } },
            { userId: 'b', round: 1, overall: 2, team: { id: 4, school: 'Iowa' } },
            { userId: 'c', round: 1, overall: 3, team: { id: 7, school: 'Navy' } },
            { userId: 'me', round: 2, overall: 4, team: { id: 3, school: 'Utah' } },
            { userId: 'b', round: 2, overall: 5, team: { id: 5, school: 'Ohio State' } },
            { userId: 'c', round: 2, overall: 6, team: { id: 8, school: 'Rice' } },
            { userId: 'me', round: 3, overall: 7, team: { id: 1, school: 'Oregon' } },
            { userId: 'b', round: 3, overall: 8, team: { id: 6, school: 'Army' } },
            { userId: 'c', round: 3, overall: 9, team: { id: 9, school: 'Tulane' } }
        ]
    };
    return { me, b, c, recap, draft, bracket: { champion: { teamId: 1, school: 'Oregon' } } };
}
const build = (over) => {
    const f = fixture();
    return buildSeasonStory({ recap: f.recap, user: f.me, leagueUsers: [f.me, f.b, f.c], season: 2026, bracket: f.bracket, draft: f.draft, ...(over || {}) });
};

describe('buildSeasonStory', () => {
    test('is null until the recap is ready', () => {
        expect(build({ recap: { ready: false } })).toBeNull();
    });

    test('names the franchise, not the person, and counts the league', () => {
        const s = build();
        expect(s.franchise).toBe('Lee Side');
        expect(s.managers).toBe(3);
    });

    test('standings ladder ranks by season total and marks you', () => {
        const { ladder } = build().standing;
        expect(ladder.map(r => [r.name, r.total, r.rank])).toEqual([
            ['Lee Side', 103, 1], ['Bo Ray', 92, 2], ['Cy Fox', 25, 3]
        ]);
        expect(ladder.filter(r => r.me).map(r => r.name)).toEqual(['Lee Side']);
    });

    test('peak is the best place you held after any regular week', () => {
        const { peak } = build().standing;
        expect(peak.rank).toBe(2);
        expect(peak.week).toBe(1);
    });

    test('best-week bars skip the thin conference-championship week', () => {
        const s = build();
        expect(s.bestWeek.week).toBe(1);
        expect(s.bestWeek.bars.map(b => b.week)).toEqual([1, 2]);
        // Roster points only: the Captain bonus is not in the bar.
        expect(s.bestWeek.bars[0].score).toBe(30);
        // What 30 is measured against: your average, and the league's best week.
        expect(s.bestWeek.avg).toBe(25);
        expect(s.bestWeek.leagueBest).toEqual({ name: 'Bo Ray', score: 55, label: 'Week 1' });
    });

    test('nemesis is skipped in a season without head-to-head games', () => {
        expect(build().nemesis).toBeNull();
    });

    test('nemesis is your real head-to-head record against each opponent', () => {
        const f = fixture();
        const ws = f.me.seasons[0].weeklyScore;
        ws[0].h2hOpponentId = 'b'; ws[0].h2hResult = 'L';
        ws[1].h2hOpponentId = 'c'; ws[1].h2hResult = 'W';
        ws[2].h2hOpponentId = 'b'; ws[2].h2hResult = 'L';
        // A postseason row never counts, even if it carried a stamp.
        ws[3].h2hOpponentId = 'c'; ws[3].h2hResult = 'L';
        const n = buildSeasonStory({ recap: f.recap, user: f.me, leagueUsers: [f.me, f.b, f.c], season: 2026, bracket: f.bracket, draft: f.draft }).nemesis;
        expect(n.games).toBe(3);
        expect(n.top).toEqual({ name: 'Bo Ray', w: 0, l: 2, t: 0 });
        expect(n.beatYou).toBe(true);
        expect(n.rows).toEqual([{ name: 'Bo Ray', w: 0, l: 2, t: 0 }, { name: 'Cy Fox', w: 1, l: 0, t: 0 }]);
    });

    test('draft: steal outscored the most earlier picks, reach was outscored by the most later ones', () => {
        const d = build().draft;
        // Duke 7, Utah 19, Oregon 55: Oregon (Rd 3) beat both earlier picks.
        expect(d.steal).toMatchObject({ school: 'Oregon', round: 3, beat: 2, score: 55 });
        expect(d.reach).toMatchObject({ school: 'Duke', round: 1, beatenBy: 2 });
        expect(d.first).toMatchObject({ school: 'Duke', isMvp: false });
    });

    test('no stored draft → no draft slide', () => {
        expect(build({ draft: null }).draft).toBeNull();
    });

    test('captain: a hit is the week your Captain was your top scorer', () => {
        const c = build().captain;
        expect(c).toMatchObject({ picks: 2, hits: 1, grade: 'B', bonus: 22 });
        expect(c.best).toMatchObject({ school: 'Oregon', points: 20 });
        expect(c.missed).toMatchObject({ school: 'Utah', captain: 'Duke', gap: 12 });
    });

    test('no Captain picks → no captain slide', () => {
        const f = fixture();
        f.me.seasons[0].weeklyScore.forEach(e => { delete e.captainTeamId; delete e.captainBonus; });
        expect(buildSeasonStory({ recap: f.recap, user: f.me, leagueUsers: [f.me, f.b, f.c], season: 2026, bracket: f.bracket, draft: f.draft }).captain).toBeNull();
    });

    test('champion names whose roster it was on', () => {
        expect(build().champion.owner).toEqual({ name: 'Lee Side', points: 55, me: true });
    });

    test('postseason leader is reported with the swing', () => {
        expect(build().swing.leader).toEqual({ name: 'Lee Side', points: 30, me: true });
    });

    test('the banquet: each award to the league\'s #1, ties shared, unwinnable ones left out', () => {
        const a = build().awards;
        const by = Object.fromEntries(a.map(x => [x.key, x]));
        // No team lost a game, and nobody played H2H: neither award appears.
        expect(a.map(x => x.key)).toEqual(['jackpot', 'late', 'flop', 'wins', 'front', 'basement', 'captain']);
        expect(by.jackpot.winners).toEqual([{ name: 'Bo Ray', me: false, tag: 'Iowa, best single team', stat: '73 pts' }]);
        // 3 rounds: the last three rounds are 2–3 (never Round 1). Utah 19 + Oregon 55.
        expect(by.late.winners[0]).toMatchObject({ name: 'Lee Side', me: true, stat: '74 pts', tag: 'Rounds 2–3 picks' });
        expect(by.late.mine).toBe(true);
        // Round 1 only: Duke's 7 beats Navy 9 and Iowa 73 to the bottom.
        expect(by.flop.winners[0]).toMatchObject({ name: 'Lee Side', stat: '7 pts', tag: 'Duke, Round 1' });
        expect(by.wins.winners.map(w => w.name)).toEqual(['Lee Side', 'Bo Ray', 'Cy Fox']);
        expect(by.wins.winners[0].stat).toBe('7 W');
        // Real standings (Captain bonus included): Bo led all three weeks, Cy trailed.
        expect(by.front.winners[0]).toMatchObject({ name: 'Bo Ray', stat: '3 wks' });
        expect(by.basement.winners[0]).toMatchObject({ name: 'Cy Fox', stat: '3 wks' });
        // Only you had Captain bonus; the others' 0 still counts against you.
        expect(by.captain.winners[0]).toMatchObject({ name: 'Lee Side', stat: '+22' });
    });

    test('Late-Round Genius is the last three rounds of a 10-round draft', () => {
        const f = fixture();
        f.draft.totalRounds = 10;
        f.draft.picks.forEach(k => { k.round += 7; });   // rounds 8, 9, 10
        const s = buildSeasonStory({ recap: f.recap, user: f.me, leagueUsers: [f.me, f.b, f.c], season: 2026, bracket: f.bracket, draft: f.draft });
        expect(s.awards.find(x => x.key === 'late').winners[0].tag).toBe('Rounds 8–10 picks');
        // No Round 1 pick stored → no First-Round Flop.
        expect(s.awards.find(x => x.key === 'flop')).toBeUndefined();
    });

    test('team colours flow into the MVP slide', () => {
        const s = build();
        expect(s.mvp.color).toBe('#154733');
        expect(s.mvp.ink).toBe('#f1e8d4');
        expect(s.mvp.mascot).toBe('Ducks');   // the MVP background reads the nickname
    });
});

describe('postseason game names', () => {
    test.each([
        ['Tony the Tiger Sun Bowl', 'Sun Bowl'],
        ['Cheez-It Citrus Bowl', 'Citrus Bowl'],
        ['College Football Playoff Semifinal at the Chick-fil-A Peach Bowl', 'Peach Bowl'],
        ['Liberty Mutual Music City Bowl', 'Music City Bowl'],
        ['Sheraton Hawaiʻi Bowl', 'Hawaiʻi Bowl'],
        ['College Football Playoff National Championship Presented by AT&T', 'National Championship'],
        ['College Football Playoff First Round Game', 'Playoff First Round'],
        ['Rose Bowl', 'Rose Bowl'],
        ['', null],
        [undefined, null]
    ])('%s → %s', (raw, short) => expect(shortBowlName(raw)).toBe(short));

    test('the Postseason MVP carries the bowls it played in, sponsor-free', () => {
        const s = build({ gameNames: { 900: 'Allstate Sugar Bowl' } });
        expect(s.postMvp.games).toEqual(['Sugar Bowl']);
        expect(build().postMvp.games).toEqual([]);   // names unknown → the slide falls back
    });
});

describe('banquet', () => {
    const p = (id, extra) => ({ id, name: id, teams: [], latePts: null, firstPick: null, wins: 0, losses: 0,
        firstWeeks: 0, lastWeeks: 0, capBonus: 0, h2hW: 0, ...extra });

    test('a count nobody got off zero has no winner; a lone eligible manager has nobody to beat', () => {
        const a = banquet([p('A', { wins: 3 }), p('B', { wins: 1 })], { lateFrom: 8, rounds: 10 }, 'A');
        expect(a.map(x => x.key)).toEqual(['wins']);
        expect(a[0]).toMatchObject({ mine: true, winners: [{ name: 'A', me: true, stat: '3 W' }] });
        expect(banquet([p('A', { latePts: 9 }), p('B')], {}, 'A').map(x => x.key)).toEqual([]);
    });

    test('a tie names every winner', () => {
        const a = banquet([p('A', { h2hW: 5 }), p('B', { h2hW: 5 }), p('C', { h2hW: 2 })], {}, 'C');
        expect(a[0].winners.map(w => w.name)).toEqual(['A', 'B']);
        expect(a[0].mine).toBe(false);
    });

    test('tied winners from different schools get a label that names neither', () => {
        const team = (school) => ({ teams: [{ school, score: 25 }] });
        const a = banquet([p('A', team('Georgia')), p('B', team('Ohio State'))], {}, 'B');
        expect(a[0]).toMatchObject({ key: 'jackpot', stat: '25 pts', tag: 'Best single team' });
        const one = banquet([p('A', team('Georgia')), p('B', { teams: [{ school: 'Iowa', score: 3 }] })], {}, 'B');
        expect(one[0].tag).toBe('Georgia, best single team');
    });

    test('First-Round Flop goes to the fewest points, and 0 can win it', () => {
        const a = banquet([p('A', { firstPick: { school: 'X', score: 0 } }), p('B', { firstPick: { school: 'Y', score: 4 } })], {}, 'B');
        expect(a[0]).toMatchObject({ key: 'flop', winners: [{ name: 'A', stat: '0 pts', tag: 'X, Round 1' }] });
    });
});

describe('helpers', () => {
    test('hex normalises and rejects junk', () => {
        expect(hex('BA0C2F')).toBe('#ba0c2f');
        expect(hex('#ba0c2f')).toBe('#ba0c2f');
        expect(hex('red')).toBeNull();
    });
    test('inkOn: dark ink on light colours, paper on dark ones', () => {
        expect(inkOn('#ffcd00')).toBe('#14172b');
        expect(inkOn('#002244')).toBe('#f1e8d4');
        expect(inkOn(null)).toBeNull();
    });
    test('displayName falls back to the person, then a placeholder', () => {
        expect(displayName({ firstName: 'Ann', lastName: 'Lee', seasons: [] }, 2026)).toBe('Ann Lee');
        expect(displayName({ seasons: [] }, 2026)).toBe('A manager');
    });
});
