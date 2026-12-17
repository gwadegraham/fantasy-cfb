// The draft projection's CFP term for the 24-team playoff (2027+): a field of
// 24, eight byes that enter at the Second Round, and five rounds for a team
// without a bye. Scoring per round comes from the real engine, so these pin
// the walk, not the point values: a champion is worth what the leagues'
// rules say a champion banks (Graham 34, Claunts 27 — see Cfp24Team.spec.js).

const {
    solveQ, expectedCfpPoints, buildPoolContext, makeFallback, projectionFormat, projectTeamPoints
} = require('../modules/draft-projection');
const { resolveConfig } = require('../modules/scoring-defaults');
const { FORMATS } = require('../modules/cfp-format');

const GRAHAM = resolveConfig('graham-league', null);
const CLAUNTS = resolveConfig('claunts-league', null);
const F24 = FORMATS[24];
const F12 = FORMATS[12];

describe('which playoff the projection models', () => {
    test('24 teams from 2027; the 12-team model for every earlier season, 2023 included', () => {
        expect(projectionFormat(2027).teamCount).toBe(24);
        expect(projectionFormat(2026).teamCount).toBe(12);
        expect(projectionFormat(2023).teamCount).toBe(12);
    });
});

describe('the bracket walk', () => {
    // m = 1 (certain to make it), q = 1 (wins every game): the champion's haul.
    test('Graham: a certain champion is worth 34 in the 24-team field, bye or not', () => {
        expect(expectedCfpPoints(9, 1, 1, 1, {}, GRAHAM, F24)).toBeCloseTo(34);   // bye
        expect(expectedCfpPoints(9, 1, 0, 1, {}, GRAHAM, F24)).toBeCloseTo(34);   // first round
    });

    test('Graham: the same champion is still 28 in the 12-team field', () => {
        expect(expectedCfpPoints(9, 1, 1, 1, {}, GRAHAM, F12)).toBeCloseTo(28);
        expect(expectedCfpPoints(9, 1, 0, 1, {}, GRAHAM)).toBeCloseTo(28);
    });

    test('Graham: a bye seed that loses its first game banks the Second Round + bye bonus', () => {
        expect(expectedCfpPoints(9, 1, 1, 0, {}, GRAHAM, F24)).toBeCloseTo(12);
    });

    test('Claunts: a certain champion is worth 27 either way', () => {
        expect(expectedCfpPoints(9, 1, 1, 1, {}, CLAUNTS, F24)).toBeCloseTo(27);
        expect(expectedCfpPoints(9, 1, 0, 1, {}, CLAUNTS, F24)).toBeCloseTo(27);
    });

    test('Claunts: a bye seed that loses in the Second Round banks the 7', () => {
        expect(expectedCfpPoints(9, 1, 1, 0, {}, CLAUNTS, F24)).toBeCloseTo(CLAUNTS.values.cfpAppearance);
    });

    test('solveQ inverts c = m·[β q⁴ + (1−β) q⁵] for five rounds', () => {
        const m = 0.6, c = 0.06, beta = 0.3;
        const q = solveQ(m, c, beta, 5);
        expect(m * (beta * q ** 4 + (1 - beta) * q ** 5)).toBeCloseTo(c, 4);
        // A fifth round to win means a higher per-game win prob for the same title odds.
        expect(q).toBeGreaterThan(solveQ(m, c, beta));
    });
});

describe('the pool', () => {
    // 40 teams with make-odds of +100 (50% raw each) and equal title odds.
    function pool(season, indepId) {
        const teams = {};
        for (let i = 1; i <= 40; i++) {
            teams[i] = { id: i, seasons: [{ season,
                conference: i === indepId ? 'FBS Independents' : 'SEC',
                cfpMakeOdds: 100, cfpChampOdds: 1000 }] };
        }
        return teams;
    }
    const sum = (o) => Object.values(o).reduce((a, b) => a + (b || 0), 0);

    test('make probs sum to 24 in 2027 and 12 in 2026', () => {
        expect(sum(buildPoolContext(pool(2027), 2027).make)).toBeCloseTo(24);
        expect(sum(buildPoolContext(pool(2026), 2026).make)).toBeCloseTo(12);
    });

    test('bye probs sum to about 8 in 2027 and 4 in 2026', () => {
        expect(sum(buildPoolContext(pool(2027), 2027).seed)).toBeCloseTo(8);
        expect(sum(buildPoolContext(pool(2026), 2026).seed)).toBeCloseTo(4);
    });

    test('an independent can earn a bye in the 24-team field, not in the 12-team model', () => {
        expect(buildPoolContext(pool(2027, 7), 2027).seed[7]).toBeGreaterThan(0);
        expect(buildPoolContext(pool(2026, 7), 2026).seed[7]).toBe(0);
    });

    test('the no-odds fallback widens with the field', () => {
        // SP+ rank 20: inside a 24-team field, outside a 12-team one.
        expect(makeFallback(20, F24)).toBe(0.5);
        expect(makeFallback(20)).toBe(0.15);
        expect(makeFallback(6, F24)).toBe(0.85);
        expect(makeFallback(6)).toBe(0.5);
    });
});

describe('a full team projection', () => {
    // The walk above is only right if projectTeamPoints hands it the season's
    // format. Same odds, same team: 2027 must run the 24-team walk.
    function pool(season) {
        const teams = {};
        for (let i = 1; i <= 40; i++) {
            teams[i] = { id: i, school: 'T' + i, seasons: [{ season, conference: 'SEC',
                expectedWins: 8, cfpMakeOdds: i <= 4 ? -400 : 150 + i * 20, cfpChampOdds: 400 + i * 200 }] };
        }
        return teams;
    }
    const cfpOf = (season, fmt) => {
        const teams = pool(season), ctx = buildPoolContext(teams, season);
        const got = projectTeamPoints(teams[1], [], ctx, {}, GRAHAM, season).cfp;
        const m = ctx.make[1], c = ctx.champ[1], b = ctx.seed[1];
        const want = expectedCfpPoints(1, m, b, solveQ(m, c, b, fmt.rounds.length), {}, GRAHAM, fmt);
        return { got, want };
    };

    test('2027 projects the 24-team walk', () => {
        const { got, want } = cfpOf(2027, F24);
        expect(got).toBeCloseTo(want, 6);
    });

    test('2026 still projects the 12-team walk', () => {
        const { got, want } = cfpOf(2026, F12);
        expect(got).toBeCloseTo(want, 6);
    });
});
