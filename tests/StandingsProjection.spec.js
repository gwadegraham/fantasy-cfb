const { buildProjections, simulateTitleOdds, winsSoFar, gamesPlayed, remainingWinsTarget } = require('../modules/standings-projection');
const { buildPoolContext, buildRankingProxy } = require('../modules/draft-projection');
const { resolveConfig } = require('../modules/scoring-defaults');

describe('winsSoFar', () => {
    const games = [
        { seasonType: 'regular', completed: true, homeId: 1, awayId: 2, homePoints: 28, awayPoints: 10 }, // 1 won (home)
        { seasonType: 'regular', completed: true, homeId: 3, awayId: 1, homePoints: 14, awayPoints: 21 }, // 1 won (away)
        { seasonType: 'regular', completed: true, homeId: 1, awayId: 4, homePoints: 7, awayPoints: 35 },  // 1 lost
        { seasonType: 'regular', completed: false, homeId: 1, awayId: 5 },                                 // not played
        { seasonType: 'postseason', completed: true, homeId: 1, awayId: 6, homePoints: 30, awayPoints: 3 } // not regular
    ];
    it('counts only completed regular wins for the team', () => {
        expect(winsSoFar(1, games)).toBe(2);
    });
});

describe('simulateTitleOdds', () => {
    it('odds sum to ~1 across managers', () => {
        const managers = [
            { userId: 'a', postExpected: 100, perGame: [{ winProb: 0.6, pointsIfWin: 3 }, { winProb: 0.4, pointsIfWin: 2 }] },
            { userId: 'b', postExpected: 90, perGame: [{ winProb: 0.5, pointsIfWin: 3 }] },
            { userId: 'c', postExpected: 110, perGame: [] }
        ];
        const odds = simulateTitleOdds(managers, 3000);
        const sum = Object.values(odds).reduce((s, v) => s + v, 0);
        expect(sum).toBeCloseTo(1, 5);
    });

    it('a strictly dominant manager wins every sim', () => {
        const odds = simulateTitleOdds([
            { userId: 'x', postExpected: 1000, perGame: [] },
            { userId: 'y', postExpected: 0, perGame: [] }
        ], 500);
        expect(odds.x).toBe(1);
        expect(odds.y).toBe(0);
    });

    it('splits credit on an exact tie', () => {
        const odds = simulateTitleOdds([
            { userId: 'x', postExpected: 100, perGame: [] },
            { userId: 'y', postExpected: 100, perGame: [] }
        ], 500);
        expect(odds.x).toBeCloseTo(0.5, 5);
        expect(odds.y).toBeCloseTo(0.5, 5);
    });
});

// Postseason uncertainty. simulateTitleOdds used to carry each manager's
// postseason haul as one fixed number in every sim, so the only thing that
// varied was the regular season — about 8 points of spread against a ~70-point
// chunk treated as already decided. A 16-point projected gap in week 3 came out
// as 93% title odds because of it.
describe('simulateTitleOdds: a football loss adds nothing', () => {
    // Football entries carry no pointsIfLoss; the simulation must treat that
    // as 0, not as some default. A loses all three games (0 points), B has 2
    // banked — B must take the title every time.
    test('flat path', () => {
        const a = { userId: 'a', postExpected: 0, perGame: [0, 0, 0].map(() => ({ winProb: 0, pointsIfWin: 9 })) };
        const b = { userId: 'b', postExpected: 2, perGame: [] };
        expect(simulateTitleOdds([a, b], 200, { postseasonSd: 0 }).b).toBe(1);
    });
    test('weekly path', () => {
        const a = { userId: 'a', postExpected: 0, byWeek: { 1: [{ teamId: 1, games: [0, 0, 0].map(() => ({ winProb: 0, pointsIfWin: 9 })) }] } };
        const b = { userId: 'b', postExpected: 2, byWeek: { 1: [] } };
        expect(simulateTitleOdds([a, b], 200, { engagement: { captainEnabled: true }, postseasonSd: 0 }).b).toBe(1);
    });
});

describe('simulateTitleOdds postseason variance', () => {
    // Two managers, no games left, separated only by a 16-point postseason
    // forecast gap — the shape of the week-3 Claunts board that prompted this.
    const pair = (gap) => ([
        { userId: 'lead', postExpected: 100 + gap, postRemaining: 70 + gap, perGame: [] },
        { userId: 'chase', postExpected: 100, postRemaining: 70, perGame: [] }
    ]);

    it('does not hand a 16-point postseason gap to the leader outright', () => {
        const odds = simulateTitleOdds(pair(16), 20000);
        // Without the draw this is a 100/0 split: the totals are constants.
        expect(odds.lead).toBeLessThan(0.85);
        expect(odds.chase).toBeGreaterThan(0.15);
    });

    it('still favours the leader', () => {
        const odds = simulateTitleOdds(pair(16), 20000);
        expect(odds.lead).toBeGreaterThan(odds.chase);
        expect(odds.lead).toBeGreaterThan(0.6);
    });

    it('widens the field as the draw grows', () => {
        const tight = simulateTitleOdds(pair(16), 20000, { postseasonSd: 4 });
        const wide = simulateTitleOdds(pair(16), 20000, { postseasonSd: 30 });
        expect(wide.chase).toBeGreaterThan(tight.chase + 0.05);
    });

    it('collapses to the old deterministic result at sd 0', () => {
        const odds = simulateTitleOdds(pair(16), 500, { postseasonSd: 0 });
        expect(odds.lead).toBe(1);
        expect(odds.chase).toBe(0);
    });

    it('leaves managers with no postseason forecast alone', () => {
        // postRemaining 0 => nothing to be uncertain about, so a pure banked-points
        // gap stays decisive however big the sd is.
        const odds = simulateTitleOdds([
            { userId: 'x', postExpected: 116, postRemaining: 0, perGame: [] },
            { userId: 'y', postExpected: 100, postRemaining: 0, perGame: [] }
        ], 500);
        expect(odds.x).toBe(1);
    });

    it('never pays out a negative postseason', () => {
        // 100 banked + a 5-point forecast, against a flat 99 with nothing left to
        // play. An unclamped draw at this sd goes deeply negative and would drag
        // the first manager below their own banked points — and below 99 — so the
        // floor is the only thing keeping this at a clean sweep.
        const odds = simulateTitleOdds([
            { userId: 'floored', postExpected: 105, postRemaining: 5, perGame: [] },
            { userId: 'flat', postExpected: 99, postRemaining: 0, perGame: [] }
        ], 5000, { postseasonSd: 60 });
        expect(odds.floored).toBe(1);
    });

});

describe('buildProjections', () => {
    const season = 2026;
    const teamsById = {
        '1': { id: 1, school: 'A', seasons: [{ season, spRating: 12, expectedWins: 9, conference: 'SEC' }] },
        '2': { id: 2, school: 'B', seasons: [{ season, spRating: -6, expectedWins: 4, conference: 'SEC' }] }
    };
    const cfg = resolveConfig('graham-league', null);
    const rankings = buildRankingProxy(season, teamsById, null);
    const poolCtx = buildPoolContext(teamsById, season);
    const mkGame = (id) => ({ id, season, seasonType: 'regular', completed: false, conferenceGame: false, neutralSite: false, homeId: 1, awayId: 2, homeTeam: 'A', awayTeam: 'B', homeConference: 'SEC', awayConference: 'Big Ten' });
    const gamesByTeam = { '1': [mkGame(101), mkGame(102)] };

    it('projects a manager: banked + expected, with per-game data', () => {
        const users = [{ _id: 'u1', firstName: 'Test', lastName: 'User', seasons: [{ season, cumulativeScore: 10, teams: [{ id: 1, school: 'A' }] }] }];
        const out = buildProjections(users, teamsById, gamesByTeam, cfg, rankings, poolCtx, season);
        expect(out).toHaveLength(1);
        expect(out[0].banked).toBe(10);
        expect(out[0].remainingCount).toBe(2);
        expect(out[0].projectedFinal).toBeGreaterThan(10);   // banked + positive expected
        expect(out[0].perGame).toHaveLength(2);
        expect(out[0].perGame[0].winProb).toBeGreaterThan(0.5); // strong team favored
        // The postseason forecast has to reach the sim separately from banked
        // points, or it gets no uncertainty draw (see POSTSEASON_SD).
        expect(out[0].postRemaining).toBeGreaterThan(0);
        // Against the RAW cumulative score, not the rounded `banked` field —
        // postExpected is built from the unrounded value.
        expect(out[0].postExpected - out[0].postRemaining).toBeCloseTo(10, 6);
    });

    it('skips users with no roster for the season', () => {
        const users = [{ _id: 'u2', firstName: 'No', lastName: 'Roster', seasons: [] }];
        expect(buildProjections(users, teamsById, gamesByTeam, cfg, rankings, poolCtx, season)).toHaveLength(0);
    });
});


// The remaining-wins target. Before a team plays, it is the preseason win
// total. Once it has played, it is null: the live ratings are used raw, because
// a pace-based target was schedule-blind (see modules/standings-projection.js).
describe('remainingWinsTarget', () => {
    const played = (n, wins) => {
        const out = [];
        for (let i = 0; i < n; i++) {
            const won = i < wins;
            out.push({ seasonType: 'regular', completed: true, homeId: 1, awayId: 2,
                       homePoints: won ? 28 : 10, awayPoints: won ? 10 : 28 });
        }
        return out;
    };

    it('carries the preseason total before anything is played', () => {
        expect(remainingWinsTarget(10.5, 1, [], 12)).toBeCloseTo(10.5, 6);
    });

    it('never asks for more wins than there are games left', () => {
        expect(remainingWinsTarget(14, 1, [], 12)).toBe(12);
        expect(remainingWinsTarget(-1, 1, [], 12)).toBe(0);
    });

    it('hands over to the live ratings once a game is played', () => {
        expect(remainingWinsTarget(10.5, 1, played(1, 1), 11)).toBeNull();
        expect(remainingWinsTarget(10.5, 1, played(8, 4), 4)).toBeNull();
    });

    it('ignores games another team played', () => {
        expect(remainingWinsTarget(10.5, 7, played(4, 2), 12)).toBeCloseTo(10.5, 6);
    });

    it('is 0 with nothing left and null with no preseason number', () => {
        expect(remainingWinsTarget(10.5, 1, played(8, 4), 0)).toBe(0);
        expect(remainingWinsTarget(null, 1, [], 8)).toBeNull();
    });
});

// The defect this replaced: two teams with the same record and the same
// preseason total were forecast the same remaining wins whatever was left on
// their schedules. Calibration spread a fixed target across the games, so a
// brutal finish and a soft one summed to the same number.
describe('buildProjections: remaining schedule strength', () => {
    const season = 2026;
    const cfg = resolveConfig('graham-league', null);
    const team = (id, sp, xw) => ({ id, school: 'T' + id, seasons: [{ season, spRating: sp, expectedWins: xw, conference: 'SEC' }] });
    const teamsById = { '1': team(1, 10, 9), '2': team(2, 0, 6), '3': team(3, 25, 11), '4': team(4, -15, 3) };
    const rankings = buildRankingProxy(season, teamsById, null);
    const poolCtx = buildPoolContext(teamsById, season);
    const g = (id, oppId, done) => ({
        id, season, seasonType: 'regular', completed: done, conferenceGame: false, neutralSite: false,
        homeId: 1, awayId: oppId, homeTeam: 'T1', awayTeam: 'T' + oppId, homeConference: 'SEC', awayConference: 'SEC',
        ...(done ? { homePoints: 30, awayPoints: 20 } : {})
    });
    const playedFour = [g(1, 2, true), g(2, 2, true), g(3, 2, true), g(4, 2, true)];
    const remainingWins = (oppId) => {
        const users = [{ _id: 'u', firstName: 'A', lastName: 'B', seasons: [{ season, cumulativeScore: 0, teams: [{ id: 1 }] }] }];
        const games = { '1': playedFour.concat([g(5, oppId, false), g(6, oppId, false)]) };
        const out = buildProjections(users, teamsById, games, cfg, rankings, poolCtx, season);
        return out[0].perGame.reduce((s, x) => s + x.winProb, 0);
    };

    it('forecasts fewer wins against a hard finish than a soft one', () => {
        expect(remainingWins(3)).toBeLessThan(remainingWins(4) - 0.5);
    });

    it('uses the raw rating gap once the team has played', () => {
        const { marginToWinProb } = require('../modules/win-probability');
        // SP+ 10 at home (+2.5) against SP+ 25, twice.
        expect(remainingWins(3)).toBeCloseTo(2 * marginToWinProb(10 - 25 + 2.5), 6);
    });
});

describe('gamesPlayed', () => {
    it('counts only this team\'s completed regular games', () => {
        const games = [
            { seasonType: 'regular', completed: true, homeId: 1, awayId: 2, homePoints: 1, awayPoints: 0 },
            { seasonType: 'regular', completed: false, homeId: 1, awayId: 2 },
            { seasonType: 'postseason', completed: true, homeId: 1, awayId: 2, homePoints: 1, awayPoints: 0 },
            { seasonType: 'regular', completed: true, homeId: 3, awayId: 4, homePoints: 1, awayPoints: 0 }
        ];
        expect(gamesPlayed(1, games)).toBe(1);
    });
});

// Captain and H2H are part of the score the scoring job writes, so a projection
// of the FINAL score has to include them. Banked points already did; the forward
// half did not, which understated every graham-league manager by 35-50 points.
describe('engagement terms', () => {
    const { expectedCaptainWeek, expectedCaptain, expectedH2H, applyEngagement } =
        require('../modules/standings-projection');

    const team = (teamId, games) => ({ teamId, games });
    const g = (week, winProb, pointsIfWin) => ({ week, winProb, pointsIfWin });

    describe('captain', () => {
        it('doubles the team with the best EXPECTED week, not the luckiest', () => {
            // B has the higher ceiling but A the higher expectation, and a
            // manager has to choose before kickoff.
            const week = [team(1, [g(3, 0.9, 10)]), team(2, [g(3, 0.1, 50)])];
            expect(expectedCaptainWeek(week, 2)).toBeCloseTo(9, 6);   // 0.9 * 10
        });

        it('scales with the multiplier', () => {
            const week = [team(1, [g(3, 0.5, 10)])];
            expect(expectedCaptainWeek(week, 2)).toBeCloseTo(5, 6);
            expect(expectedCaptainWeek(week, 3)).toBeCloseTo(10, 6);
        });

        it('pays nothing for a team that cannot score', () => {
            expect(expectedCaptainWeek([team(1, [g(3, 0, 20)])], 2)).toBe(0);
            expect(expectedCaptainWeek([], 2)).toBe(0);
        });

        it('adds a team up across a double-game week', () => {
            const week = [team(1, [g(3, 0.5, 10), g(3, 0.5, 10)]), team(2, [g(3, 0.9, 8)])];
            expect(expectedCaptainWeek(week, 2)).toBeCloseTo(10, 6);   // 5 + 5 beats 7.2
        });

        it('sums across every remaining week', () => {
            const byWeek = { 3: [team(1, [g(3, 1, 4)])], 4: [team(1, [g(4, 1, 6)])] };
            expect(expectedCaptain(byWeek, 2)).toBeCloseTo(10, 6);
        });
    });

    describe('H2H', () => {
        const mgr = (userId, byWeek) => ({ userId, byWeek, projectedFinal: 100, expCaptain: 0, expH2H: 0 });

        it('is zero-sum: a week pays out one win bonus per pairing, however well everyone plays', () => {
            const a = mgr('a', { 3: [team(1, [g(3, 1, 30)])] });   // certain to score 30
            const b = mgr('b', { 3: [team(2, [g(3, 1, 30)])] });   // also certain to score 30
            const out = expectedH2H([a, b], ['a', 'b'], [3], 3, 1);
            expect(out.a + out.b).toBeCloseTo(3, 6);
        });

        it('splits the bonus when two managers are evenly matched', () => {
            const a = mgr('a', { 3: [team(1, [g(3, 0.5, 10)])] });
            const b = mgr('b', { 3: [team(2, [g(3, 0.5, 10)])] });
            const out = expectedH2H([a, b], ['a', 'b'], [3], 3, 0);
            expect(out.a).toBeCloseTo(1.5, 1);
            expect(out.b).toBeCloseTo(1.5, 1);
        });

        it('favours the stronger manager without ever paying both in full', () => {
            const a = mgr('a', { 3: [team(1, [g(3, 0.95, 20)])] });
            const b = mgr('b', { 3: [team(2, [g(3, 0.05, 20)])] });
            const out = expectedH2H([a, b], ['a', 'b'], [3], 3, 0);
            expect(out.a).toBeGreaterThan(out.b);
            expect(out.a + out.b).toBeCloseTo(3, 6);
        });

        it('pays nobody with fewer than two managers', () => {
            const a = mgr('a', { 3: [team(1, [g(3, 1, 10)])] });
            expect(expectedH2H([a], ['a'], [3], 3, 0)).toEqual({ a: 0 });
        });
    });

    describe('applyEngagement', () => {
        const mk = () => [
            { userId: 'a', projectedFinal: 100, byWeek: { 3: [team(1, [g(3, 1, 10)])] }, expCaptain: 0, expH2H: 0 },
            { userId: 'b', projectedFinal: 100, byWeek: { 3: [team(2, [g(3, 1, 4)])] }, expCaptain: 0, expH2H: 0 }
        ];

        it('leaves a classic league untouched', () => {
            const m = mk();
            applyEngagement(m, { captainEnabled: false, h2hEnabled: false });
            expect(m.map(x => x.projectedFinal)).toEqual([100, 100]);
            expect(m.map(x => x.expCaptain)).toEqual([0, 0]);
        });

        it('adds the captain term only when captain is on', () => {
            const m = mk();
            applyEngagement(m, { captainEnabled: true, captainMultiplier: 2, h2hEnabled: false });
            expect(m[0].expCaptain).toBeCloseTo(10, 6);
            expect(m[0].projectedFinal).toBe(110);
            expect(m[0].expH2H).toBe(0);
        });

        it('adds the H2H term only when H2H is on, and a wins it here', () => {
            const m = mk();
            applyEngagement(m, { captainEnabled: false, h2hEnabled: true, h2hWinBonus: 3, h2hTieBonus: 0 });
            expect(m[0].expCaptain).toBe(0);
            expect(m[0].expH2H).toBeCloseTo(3, 6);   // a scores 10, b scores 4, certain
            expect(m[1].expH2H).toBeCloseTo(0, 6);
        });
    });
});

// The weekly simulation (Captain / H2H on) is one code path for both sports;
// only the shape of a game entry differs (basketball carries pointsIfLoss,
// which can be negative). Each fixture below is run in both shapes.
describe('simulateTitleOdds: the week under way and the tie bonus (both sports)', () => {
    const SHAPES = {
        football: (pts) => ({ winProb: 1, pointsIfWin: pts }),
        basketball: (pts) => (pts >= 0 ? { winProb: 1, pointsIfWin: pts, pointsIfLoss: -1 } : { winProb: 0, pointsIfWin: 5, pointsIfLoss: pts })
    };
    const week = (game) => ({ 1: [{ teamId: 1, games: [game] }] });
    const run = (ms, eng, extra) => simulateTitleOdds(ms, 50, Object.assign({ engagement: eng, postseasonSd: 0, pinnedIds: ['a', 'b'] }, extra));

    test('basketball: a NEGATIVE banked week (a penalised loss) still counts in the matchup', () => {
        // A banked -2 this week; B has a certain -1 left. B wins the week.
        //   right:           A 3, B 2 - 1 + 3 = 4  -> B
        //   negative banked dropped (a "> 0" guard): A wins the week, 6 vs 1 -> A
        const eng = { h2hEnabled: true, h2hWinBonus: 3, h2hTieBonus: 0 };
        const ms = [
            { userId: 'a', postExpected: 3, byWeek: { 1: [] }, bankedWeek: { 1: -2 } },
            { userId: 'b', postExpected: 2, byWeek: { 1: [{ teamId: 1, games: [{ winProb: 0, pointsIfWin: 0, pointsIfLoss: -1 }] }] } }
        ];
        expect(run(ms, eng, { h2hExact: true }).b).toBe(1);
    });

    describe.each(Object.keys(SHAPES))('%s', (sport) => {
        const certain = SHAPES[sport];

        test('the banked week decides the matchup but is NOT added to the season total again', () => {
            // A banked 10 this week (already inside postExpected 4) with nothing
            // left; B has a certain 5 to come; C sits outside the H2H on 7.5.
            //   right:                A wins the week, 4 + 3 = 7;  B 5;  C 7.5 -> C
            //   banked dropped:       B wins the week, 5 + 3 = 8         -> B
            //   banked folded again:  A = 4 + 10 + 3 = 17                -> A
            const eng = { h2hEnabled: true, h2hWinBonus: 3, h2hTieBonus: 0 };
            const ms = [
                { userId: 'a', postExpected: 4, byWeek: { 1: [] }, bankedWeek: { 1: 10 } },
                { userId: 'b', postExpected: 0, byWeek: week(certain(5)) },
                { userId: 'c', postExpected: 7.5, byWeek: {} }
            ];
            expect(run(ms, eng, { h2hExact: true }).c).toBe(1);
            // Without h2hExact the banked week is ignored: B wins it, 5 + 3 = 8 -> B.
            expect(run(ms, eng).b).toBe(1);
        });

        test('a tie pays h2hTieBonus to each side — not half a win, not a whole one', () => {
            // A and B tie with a certain equal score every sim. The tie bonus (1)
            // is deliberately NOT winBonus / 2 (1.5): that value would let the
            // old "half a win apiece" pass. C, outside the H2H, sits on top of
            // the score A and B share plus 1.2.
            //   right:          A = B = s + 1   < C = s + 1.2 -> C
            //   tie = win / 2:  A = B = s + 1.5 > C           -> A, B
            //   tie = win:      A = B = s + 3                 -> A, B
            const eng = { h2hEnabled: true, h2hWinBonus: 3, h2hTieBonus: 1 };
            const s = sport === 'football' ? 4 : -1;
            const g = certain(s);
            const ms = [
                { userId: 'a', postExpected: 0, byWeek: week(g) },
                { userId: 'b', postExpected: 0, byWeek: week(g) },
                { userId: 'c', postExpected: s + 1.2, byWeek: {} }
            ];
            expect(run(ms, eng).c).toBe(1);
            expect(run(ms, eng, { h2hExact: true }).c).toBe(1);
            // And it is paid to BOTH sides: with C on s + 0.5, a tie paying 1
            // each puts A and B level on top; paying nothing (or one side) does not.
            //   right:        A = B = s + 1 > C -> A, B share
            //   tie unpaid:   A = B = s     < C -> C
            //   one side:     A = s + 1     > C -> A alone
            ms[2].postExpected = s + 0.5;
            const odds = run(ms, eng);
            expect(odds.a).toBeCloseTo(0.5, 9);
            expect(odds.b).toBeCloseTo(0.5, 9);
        });
    });
});
