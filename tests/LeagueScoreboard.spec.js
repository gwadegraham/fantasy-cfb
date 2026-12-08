// Pure unit tests for modules/league-scoreboard.js — the week resolution,
// owner/points overlay and game shaping that the scoreboard endpoint feeds on.
// No DB: everything here takes plain objects.

const {
    pointsByTeamGame, ownersByTeam, weekWindows, defaultWeek, weekState, holdUntil,
    postseasonWindow, defaultSlate, postseasonKind,
    gameState, conferenceList, conferenceLabel, fbsConferenceNames, weekRangeOf,
    weekList, recordsByTeam, spreadSideOf, shapeGames, initialsOf,
    WEEK_TAIL_MS, MAX_GAME_MS
} = require('../modules/league-scoreboard');

const HOUR = 3600 * 1000;

function user(o) {
    return Object.assign({
        _id: 'u1', firstName: 'Garrett', lastName: 'Graham', color: '#ed5858',
        seasons: [{ season: 2026, franchiseName: 'Gridiron Gang', teams: [], weeklyScore: [] }]
    }, o);
}

function game(o) {
    return Object.assign({
        id: 401, week: 2, seasonType: 'regular',
        startDate: '2026-09-05T16:00:00.000Z',
        homeId: 1, homeTeam: 'Ohio State', homeConference: 'Big Ten',
        awayId: 2, awayTeam: 'Texas', awayConference: 'SEC'
    }, o);
}

function ctx(o) {
    return Object.assign({
        owners: {}, points: {}, teams: {}, ranks: {}, lines: {}, records: {},
        nowMs: Date.parse('2026-09-05T18:00:00.000Z')
    }, o);
}

describe('ownersByTeam', () => {
    test('maps every drafted team to its manager', () => {
        const users = [user({
            seasons: [{ season: 2026, franchiseName: 'Gridiron Gang', teams: [{ id: 1 }, { id: 9 }] }]
        })];
        const owners = ownersByTeam(users, 2026);
        expect(Object.keys(owners)).toEqual(['1', '9']);
        expect(owners[1]).toMatchObject({
            userId: 'u1', name: 'Garrett Graham', franchise: 'Gridiron Gang', initials: 'GG'
        });
        expect(owners[1]).toBe(owners[9]);
    });

    test('ignores seasons other than the one asked for', () => {
        const users = [user({ seasons: [{ season: 2025, teams: [{ id: 1 }] }] })];
        expect(ownersByTeam(users, 2026)).toEqual({});
    });

    test('survives a manager with no teams and a missing name', () => {
        const users = [user({ firstName: undefined, lastName: undefined, seasons: [{ season: 2026 }] })];
        const owners = ownersByTeam(users, 2026);
        expect(owners).toEqual({});
        expect(initialsOf(undefined, undefined)).toBe('?');
    });
});

describe('pointsByTeamGame', () => {
    test('includes the Captain bonus, shared across the captained team\'s games by their base points', () => {
        // Captained team 5 at 3x scored 2 + 1 = 3 base, so the week row carries
        // a bonus of 6 (2 x 3) — on the WEEK, not on either game.
        const users = [{ seasons: [{ season: 2026, weeklyScore: [{ week: 2, captainTeamId: 5, captainBonus: 6, scoreByTeam: [
            { teamId: 5, gameId: 1, score: 2 }, { teamId: 5, gameId: 2, score: 1 }, { teamId: 7, gameId: 3, score: 4 }] }] }] }];
        expect(pointsByTeamGame(users, 2026, 2)).toEqual({ '5:1': 6, '5:2': 3, '7:3': 4 });
    });

    test('a fractional multiplier is shown to one decimal, not as floating-point noise', () => {
        // 1.7x over 1 + 2 base: bonus 2.1, so game 1 is 1 + 0.7 (0.7000000000000001 unrounded).
        const users = [{ seasons: [{ season: 2026, weeklyScore: [{ week: 2, captainTeamId: 5, captainBonus: 2.1, scoreByTeam: [
            { teamId: 5, gameId: 1, score: 1 }, { teamId: 5, gameId: 2, score: 2 }] }] }] }];
        expect(pointsByTeamGame(users, 2026, 2)).toEqual({ '5:1': 1.7, '5:2': 3.4 });
    });

    test('a captained team\'s penalised loss shows undoubled and takes no share', () => {
        // Win +5 and Q4 loss −2: the bonus is 5 (the win only), all of it on the win.
        const users = [{ seasons: [{ season: 2026, weeklyScore: [{ week: 2, captainTeamId: 5, captainBonus: 5, scoreByTeam: [
            { teamId: 5, gameId: 1, score: 5 }, { teamId: 5, gameId: 2, score: -2 }] }] }] }];
        expect(pointsByTeamGame(users, 2026, 2)).toEqual({ '5:1': 10, '5:2': -2 });
    });

    test('a captained team that scored nothing earns no bonus (and no division by zero)', () => {
        const users = [{ seasons: [{ season: 2026, weeklyScore: [{ week: 2, captainTeamId: 5, captainBonus: 0, scoreByTeam: [{ teamId: 5, gameId: 1, score: 0 }] }] }] }];
        expect(pointsByTeamGame(users, 2026, 2)).toEqual({ '5:1': 0 });
    });

    const users = [user({
        seasons: [{
            season: 2026,
            teams: [{ id: 1 }],
            weeklyScore: [
                { week: 1, scoreByTeam: [{ teamId: 1, gameId: 300, score: 9 }] },
                { week: 2, scoreByTeam: [{ teamId: 1, gameId: 401, score: 14 }] }
            ]
        }]
    })];

    test('keys points by team AND game so other weeks cannot bleed in', () => {
        expect(pointsByTeamGame(users, 2026, 2)).toEqual({ '1:401': 14 });
    });

    test('skips entries missing an id — an unscored game is not a zero', () => {
        const partial = [user({
            seasons: [{ season: 2026, weeklyScore: [{ week: 2, scoreByTeam: [{ teamId: 1, score: 3 }] }] }]
        })];
        expect(pointsByTeamGame(partial, 2026, 2)).toEqual({});
    });
});

describe('weekWindows / defaultWeek', () => {
    const games = [
        { week: 1, startDate: '2026-08-29T16:00:00.000Z' },
        { week: 1, startDate: '2026-08-29T23:30:00.000Z' },
        { week: 2, startDate: '2026-09-05T16:00:00.000Z' },
        { week: 3, startDate: '2026-09-12T16:00:00.000Z' }
    ];
    const windows = weekWindows(games);

    test('one window per week, kickoff-bounded and week-ordered', () => {
        expect(windows.map(w => w.week)).toEqual([1, 2, 3]);
        expect(windows[0].first).toBe(Date.parse('2026-08-29T16:00:00.000Z'));
        expect(windows[0].last).toBe(Date.parse('2026-08-29T23:30:00.000Z'));
    });

    test('games with an unparseable date do not create a window', () => {
        expect(weekWindows([{ week: 4, startDate: 'not a date' }])).toEqual([]);
    });

    test('a slate in progress wins', () => {
        expect(defaultWeek(windows, Date.parse('2026-09-05T20:00:00.000Z'))).toBe(2);
    });

    test('the week tail keeps a just-finished slate current', () => {
        const justInside = Date.parse('2026-09-05T16:00:00.000Z') + WEEK_TAIL_MS - HOUR;
        expect(defaultWeek(windows, justInside)).toBe(2);
    });

    test('midweek looks forward, not back at the settled week', () => {
        expect(defaultWeek(windows, Date.parse('2026-09-08T12:00:00.000Z'))).toBe(3);
    });

    test('after the last game it holds on the final week', () => {
        expect(defaultWeek(windows, Date.parse('2027-01-01T00:00:00.000Z'))).toBe(3);
    });

    test('preseason opens on week 1', () => {
        expect(defaultWeek(windows, Date.parse('2026-07-01T00:00:00.000Z'))).toBe(1);
    });

    test('no games at all resolves to null rather than throwing', () => {
        expect(defaultWeek([], Date.now())).toBe(null);
    });
});

// The weekend hold. Without it the app flipped to next week at ~3:30 AM Sunday
// (9:30 PM Saturday kickoff + 6h tail), so Sunday-afternoon H2H checks landed on
// a week nobody had played. Real 2026 kickoffs; times in the names are Central.
describe('weekState { hold: true }', () => {
    const at = (iso) => Date.parse(iso);
    const windows = weekWindows([
        { week: 7, startDate: '2026-10-17T16:00:00.000Z' },
        { week: 7, startDate: '2026-10-18T02:30:00.000Z' },   // Sat 9:30 PM CDT
        { week: 8, startDate: '2026-10-22T23:30:00.000Z' },   // Thu 6:30 PM CDT
        { week: 8, startDate: '2026-10-25T02:00:00.000Z' }
    ]);
    const hold = { hold: true };

    test('Sunday afternoon stays on the finished week', () => {
        const sun2pm = at('2026-10-18T19:00:00.000Z');
        expect(weekState(windows, sun2pm, hold)).toEqual({ week: 7, live: false });
        // ...where the unheld answer has already moved on. This is the bug.
        expect(weekState(windows, sun2pm).week).toBe(8);
    });

    test('lets go at Monday 07:00 Central, not a minute before', () => {
        expect(defaultWeek(windows, at('2026-10-19T11:59:00.000Z'), hold)).toBe(7);  // 6:59 AM CDT
        expect(defaultWeek(windows, at('2026-10-19T12:01:00.000Z'), hold)).toBe(8);  // 7:01 AM CDT
    });

    test('a slate in progress still wins, and reads as live', () => {
        expect(weekState(windows, at('2026-10-23T01:00:00.000Z'), hold)).toEqual({ week: 8, live: true });
    });

    test('opt-in: without it the weekend is not held (basketball shares this)', () => {
        expect(defaultWeek(windows, at('2026-10-18T19:00:00.000Z'))).toBe(8);
    });

    // DST ends Sun 1 Nov 2026, so that Monday's 07:00 CST is 13:00Z, an hour
    // later in UTC than the October boundary above.
    test('holds across the DST change to Monday 07:00 CST', () => {
        const lastKick = at('2026-11-01T02:30:00.000Z');       // Sat 31 Oct 9:30 PM CDT
        expect(holdUntil(lastKick)).toBe(at('2026-11-02T13:00:00.000Z'));
    });

    // Labor Day: week 1 ends on a Monday night. Monday 07:00 that day is
    // already behind it, so only the ordinary tail applies — holding to the
    // NEXT Monday would cover all of Tue-Thu and hide week 2.
    test('a Monday-night finale uses the plain tail, not a week-long hold', () => {
        const mon = at('2026-09-07T23:30:00.000Z');            // Mon 6:30 PM CDT
        expect(holdUntil(mon)).toBe(mon + WEEK_TAIL_MS);
        const labor = weekWindows([
            { week: 1, startDate: '2026-09-07T23:30:00.000Z' },
            { week: 2, startDate: '2026-09-10T23:30:00.000Z' }
        ]);
        expect(defaultWeek(labor, at('2026-09-08T14:00:00.000Z'), hold)).toBe(2);
    });

    test('after the season it still lands on the final week', () => {
        expect(defaultWeek(windows, at('2027-01-01T00:00:00.000Z'), hold)).toBe(8);
    });
});

describe('gameState', () => {
    const start = Date.parse('2026-09-05T16:00:00.000Z');

    test('completed is final regardless of the clock', () => {
        expect(gameState(game({ completed: true, period: 3 }), start + HOUR)).toBe('final');
    });

    test('not yet kicked off is pre', () => {
        expect(gameState(game(), start - HOUR)).toBe('pre');
    });

    test('kicked off and unfinished is live', () => {
        expect(gameState(game(), start + HOUR)).toBe('live');
    });

    test('a stuck completed flag reads final once the game window passes', () => {
        expect(gameState(game(), start + MAX_GAME_MS + HOUR)).toBe('final');
    });

    // Regression: UAlbany at Buffalo, 3 Sep 2026. A weather delay put the 4th
    // quarter past the old 6h cutoff, so the card read FINAL — with a frozen
    // score, because the poller gates on the same number and had stopped too —
    // while the game was still on TV.
    test('a game delayed past six hours is still live', () => {
        expect(gameState(game(), start + 7 * HOUR)).toBe('live');
    });

    // A TBD kickoff's startDate is midnight EASTERN on the game date — a
    // placeholder, not a time. Compared to the clock it walks the card into
    // 'live' the night before and 'final' by mid-morning, so the game would
    // read FINAL with no score while it was actually being played. Every game
    // so far has had its time firmed before the date arrived (the weekly
    // schedule pull in update-enrichment-job.js), which is the only reason this
    // never shipped a visibly wrong card.
    test('a TBD kickoff is pre, however long its placeholder has passed', () => {
        const tbd = game({ startTimeTbd: true });
        expect(gameState(tbd, start + HOUR)).toBe('pre');
        expect(gameState(tbd, start + MAX_GAME_MS + HOUR)).toBe('pre');
    });

    test('a TBD game that is actually over still reads final', () => {
        expect(gameState(game({ startTimeTbd: true, completed: true }), start + HOUR)).toBe('final');
    });

    // The window is what stops a stuck `completed` flag from reading live all
    // week, so it must stay finite even as it widens.
    test('the game window is between six and twelve hours', () => {
        expect(MAX_GAME_MS).toBeGreaterThan(6 * HOUR);
        expect(MAX_GAME_MS).toBeLessThanOrEqual(12 * HOUR);
    });
});

describe('shapeGames', () => {
    test('kickoff order, ties broken by id so refreshes cannot reshuffle', () => {
        const games = [
            game({ id: 3, startDate: '2026-09-05T20:00:00.000Z' }),
            game({ id: 2, startDate: '2026-09-05T16:00:00.000Z' }),
            game({ id: 1, startDate: '2026-09-05T16:00:00.000Z' })
        ];
        expect(shapeGames(games, ctx()).map(g => g.id)).toEqual([1, 2, 3]);
    });

    test('attaches the owner and that game\'s points to a drafted side', () => {
        const owners = { 1: { userId: 'u1', name: 'Garrett Graham', firstName: 'Garrett', franchise: 'GG', color: '#ed5858', avatarUrl: null, initials: 'GG' } };
        const [g] = shapeGames([game()], ctx({ owners, points: { '1:401': 14 } }));
        expect(g.home.owner).toMatchObject({ name: 'Garrett Graham', points: 14 });
        expect(g.away.owner).toBe(null);
        expect(g.leagueGame).toBe(true);
    });

    test('a game with nobody\'s teams in it is not a league game', () => {
        const [g] = shapeGames([game()], ctx());
        expect(g.leagueGame).toBe(false);
        expect(g.home.owner).toBe(null);
    });

    test('an owned team with no points yet reports null, not 0', () => {
        const owners = { 1: { userId: 'u1', name: 'G G', firstName: 'G', franchise: null, color: null, avatarUrl: null, initials: 'GG' } };
        const [g] = shapeGames([game()], ctx({ owners }));
        expect(g.home.owner.points).toBe(null);
    });

    test('period and clock are dropped once a game is not live', () => {
        const [g] = shapeGames([game({ completed: true, period: 4, clock: '00:00' })], ctx());
        expect(g.state).toBe('final');
        expect(g.period).toBe(null);
        expect(g.clock).toBe(null);
    });

    test('situation rides along on a live game', () => {
        const [g] = shapeGames([game({
            period: 3, clock: '7:42', situation: '3rd & 7 at LSU 32'
        })], ctx());
        expect(g.state).toBe('live');
        expect(g.situation).toBe('3rd & 7 at LSU 32');
    });

    test('situation is dropped once a game is not live', () => {
        const [g] = shapeGames([game({ completed: true, situation: '3rd & 7 at LSU 32' })], ctx());
        expect(g.state).toBe('final');
        expect(g.situation).toBe(null);
    });

    // The card shows down-and-distance only; the play description is a full
    // sentence that belongs on the game detail page, not in a 40-card grid.
    test('lastPlay is not shipped to the scoreboard client', () => {
        const [g] = shapeGames([game({
            period: 3, situation: '3rd & 7 at LSU 32', lastPlay: 'Ewers pass complete for 8 yds'
        })], ctx());
        expect(g.lastPlay).toBeUndefined();
    });

    // CFBD sends the SIDE, not a team name — verified against a live game:
    // { possession: 'away', homeTeam: 'Buffalo Bulls', ... }. The old
    // `possession === team` check compared that to a school name, so it was
    // never true and the marker never rendered on any surface.
    test('possession is flagged from the CFBD side value', () => {
        const [g] = shapeGames([game({ possession: 'away', period: 3 })], ctx());
        expect(g.away.possession).toBe(true);
        expect(g.home.possession).toBe(false);
    });

    test('possession still resolves if CFBD ever sends a team name instead', () => {
        const [g] = shapeGames([game({ possession: 'Texas', period: 3 })], ctx());
        expect(g.away.possession).toBe(true);
        expect(g.home.possession).toBe(false);
    });

    test('no possession value leaves both sides unflagged', () => {
        const [g] = shapeGames([game({ period: 3 })], ctx());
        expect(g.away.possession).toBe(false);
        expect(g.home.possession).toBe(false);
    });

    test('ranked is true when either side is in the AP poll', () => {
        const [g] = shapeGames([game()], ctx({ ranks: { Texas: 7 } }));
        expect(g.ranked).toBe(true);
        expect(g.away.rank).toBe(7);
        expect(g.home.rank).toBe(null);
    });

    test('logo and abbreviation come from the team map, not the game doc', () => {
        const teams = { 1: { abbr: 'OSU', logo: 'https://x/osu.png' } };
        const [g] = shapeGames([game()], ctx({ teams }));
        expect(g.home).toMatchObject({ abbr: 'OSU', logo: 'https://x/osu.png' });
        expect(g.away).toMatchObject({ abbr: null, logo: null });
    });

    test('the record lands on the side it belongs to', () => {
        const [g] = shapeGames([game()], ctx({ records: { 1: '3-1' } }));
        expect(g.home.record).toBe('3-1');
        expect(g.away.record).toBe(null);
    });

    test('only the favoured side carries the spread', () => {
        const [g] = shapeGames([game()], ctx({ lines: { 401: { formattedSpread: 'Ohio State -6.5' } } }));
        expect(g.home.line).toBe('-6.5');
        expect(g.away.line).toBe(null);
    });

    test('the chosen betting line rides along for pregame display', () => {
        const [g] = shapeGames([game()], ctx({ lines: { 401: { formattedSpread: 'Ohio State -6.5', overUnder: 52.5 } } }));
        expect(g.spread).toBe('Ohio State -6.5');
        expect(g.overUnder).toBe(52.5);
    });
});

describe('recordsByTeam', () => {
    test('formats a season record per team', () => {
        expect(recordsByTeam([{ teamId: 1, total: { wins: 3, losses: 1 } }])).toEqual({ 1: '3-1' });
    });

    // 0-0 is a real record, and every team on a slate has a Record doc — dropping
    // it would badge one row and leave its opponent bare.
    test('a team that has not played yet reports 0-0', () => {
        expect(recordsByTeam([{ teamId: 1, total: { wins: 0, losses: 0 } }])).toEqual({ 1: '0-0' });
    });

    test('ties get a third segment', () => {
        expect(recordsByTeam([{ teamId: 1, total: { wins: 3, losses: 1, ties: 1 } }])).toEqual({ 1: '3-1-1' });
    });

    test('docs missing a total or an id are skipped rather than throwing', () => {
        expect(recordsByTeam([{ teamId: 1 }, { total: { wins: 2, losses: 0 } }, null])).toEqual({});
    });
});

describe('spreadSideOf', () => {
    const g = { homeTeam: 'Georgia Tech', awayTeam: 'Colorado' };

    test('attributes the line to the favoured side', () => {
        expect(spreadSideOf('Georgia Tech -7', g)).toEqual({ side: 'home', line: '-7' });
        expect(spreadSideOf('Colorado -3.5', g)).toEqual({ side: 'away', line: '-3.5' });
    });

    // Splitting on '-' would credit this to "Bethune" and match nothing.
    test('a hyphenated team name is parsed from the trailing number', () => {
        const hy = { homeTeam: 'UCF', awayTeam: 'Bethune-Cookman' };
        expect(spreadSideOf('Bethune-Cookman -3.5', hy)).toEqual({ side: 'away', line: '-3.5' });
    });

    test('a whole-number line loses its trailing zero', () => {
        expect(spreadSideOf('Georgia Tech -16.0', g)).toEqual({ side: 'home', line: '-16' });
    });

    // A spread shown against the wrong team is worse than showing none.
    test('a team name that matches neither side is dropped', () => {
        expect(spreadSideOf('Clemson -7', g)).toBe(null);
    });

    test('unparseable or absent input is null', () => {
        expect(spreadSideOf('EVEN', g)).toBe(null);
        expect(spreadSideOf(null, g)).toBe(null);
    });
});

describe('conferenceLabel', () => {
    test('shortens the names too long for the filter control', () => {
        expect(conferenceLabel('American Athletic')).toBe('AAC');
        expect(conferenceLabel('Mountain West')).toBe('MWC');
        expect(conferenceLabel('FCS Independents')).toBe('FCS Ind');
    });

    test('names that are already short pass through untouched', () => {
        expect(conferenceLabel('SEC')).toBe('SEC');
        expect(conferenceLabel('Big 12')).toBe('Big 12');
        expect(conferenceLabel('Pac-12')).toBe('Pac-12');
    });

    // Realignment invents conferences faster than a hardcoded map can track, so
    // an unknown name must degrade to itself rather than to blank or undefined.
    test('an unknown conference falls back to its full name', () => {
        expect(conferenceLabel('Pac-16')).toBe('Pac-16');
    });
});

describe('conferenceList', () => {
    test('deduped, derived from the slate, and labelled for display', () => {
        const games = [
            game(),
            game({ id: 402, homeConference: 'ACC', awayConference: 'Mountain West' })
        ];
        expect(conferenceList(games)).toEqual([
            { name: 'ACC', label: 'ACC' },
            { name: 'Mountain West', label: 'MWC' },
            { name: 'SEC', label: 'SEC' },
            { name: 'Big Ten', label: 'Big Ten' }
        ].sort((a, b) => a.label.localeCompare(b.label)));
    });

    // The value has to stay the full name — that is what the Game docs carry
    // and what the client filters on.
    test('keeps the full name as the value behind a shortened label', () => {
        const [first] = conferenceList([game({ homeConference: 'Conference USA', awayConference: null })]);
        expect(first).toEqual({ name: 'Conference USA', label: 'CUSA' });
    });

    test('sorted by the label the dropdown actually shows', () => {
        const games = [game({ homeConference: 'Mid-American', awayConference: 'Big Sky' })];
        expect(conferenceList(games).map(c => c.label)).toEqual(['Big Sky', 'MAC']);
    });

    test('an independent with no conference does not become a blank option', () => {
        expect(conferenceList([game({ homeConference: null, awayConference: undefined })])).toEqual([]);
    });

    test('narrows to FBS when given the league\'s conference universe', () => {
        const games = [game({ homeConference: 'SEC', awayConference: 'SWAC' })];
        const fbs = new Set(['SEC', 'Big Ten']);
        expect(conferenceList(games, fbs)).toEqual([{ name: 'SEC', label: 'SEC' }]);
    });

    test('without the FBS set every conference is still offered', () => {
        const games = [game({ homeConference: 'SEC', awayConference: 'SWAC' })];
        expect(conferenceList(games).map(c => c.name)).toEqual(['SEC', 'SWAC']);
    });
});

describe('fbsConferenceNames', () => {
    test('collects the conferences of every non-FCS team', () => {
        const teams = [
            { conference: 'SEC', classification: 'fbs' },
            { conference: 'SWAC', classification: 'fcs' },
            { conference: 'Big Ten', classification: 'fbs' }
        ];
        expect([...fbsConferenceNames(teams)].sort()).toEqual(['Big Ten', 'SEC']);
    });

    // Docs written before the classification field all came from CFBD's
    // /teams/fbs endpoint, so an absent value means FBS — same rule as
    // modules/team-scope.js. Treating it as unknown would silently drop
    // conferences from the filter.
    test('a missing classification counts as FBS', () => {
        expect([...fbsConferenceNames([{ conference: 'Pac-12' }])]).toEqual(['Pac-12']);
    });

    test('teams with no conference are skipped', () => {
        expect([...fbsConferenceNames([{ classification: 'fbs' }, null])]).toEqual([]);
    });
});

describe('weekRangeOf', () => {
    const windows = weekWindows([
        { week: 1, startDate: '2026-08-29T16:00:00.000Z' },
        { week: 1, startDate: '2026-09-01T02:30:00.000Z' },
        { week: 2, startDate: '2026-09-05T16:00:00.000Z' }
    ]);

    test('returns the first and last kickoff of the week', () => {
        expect(weekRangeOf(windows, 1)).toEqual({
            first: '2026-08-29T16:00:00.000Z',
            last: '2026-09-01T02:30:00.000Z'
        });
    });

    test('a one-game week collapses to the same instant twice', () => {
        expect(weekRangeOf(windows, 2)).toEqual({
            first: '2026-09-05T16:00:00.000Z',
            last: '2026-09-05T16:00:00.000Z'
        });
    });

    test('a week with no games is null, not a broken range', () => {
        expect(weekRangeOf(windows, 9)).toBe(null);
        expect(weekRangeOf(null, 1)).toBe(null);
    });
});

describe('weekList', () => {
    const windows = weekWindows([
        { week: 1, startDate: '2026-08-29T16:00:00.000Z' },
        { week: 1, startDate: '2026-09-01T02:30:00.000Z' },
        { week: 2, startDate: '2026-09-05T16:00:00.000Z' }
    ]);

    test('every week carries its own dates for the picker', () => {
        expect(weekList(windows)).toEqual([
            { week: 1, first: '2026-08-29T16:00:00.000Z', last: '2026-09-01T02:30:00.000Z' },
            { week: 2, first: '2026-09-05T16:00:00.000Z', last: '2026-09-05T16:00:00.000Z' }
        ]);
    });

    test('no windows is an empty list, not a throw', () => {
        expect(weekList(null)).toEqual([]);
    });
});

// The 2026 calendar: Army-Navy alone on Sat 12 Dec, the first bowl Tue 15 Dec,
// the title game 25 Jan.
describe('defaultSlate — regular weeks, then the postseason', () => {
    const t = (iso) => Date.parse(iso);
    const regular = [
        { week: 14, first: t('2026-12-04T23:00:00Z'), last: t('2026-12-06T01:00:00Z') },
        { week: 15, first: t('2026-12-12T20:00:00Z'), last: t('2026-12-12T20:00:00Z') }
    ];
    const post = postseasonWindow([
        { startDate: '2026-12-15T22:30:00Z' }, { startDate: '2027-01-26T00:30:00Z' }, { startDate: 'not a date' }
    ]);

    test('the postseason collapses to one window over every game', () => {
        expect(post).toEqual({ week: 'post', first: t('2026-12-15T22:30:00Z'), last: t('2027-01-26T00:30:00Z') });
        expect(postseasonWindow([])).toBeNull();
    });

    test('Army-Navy week holds through Sunday', () => {
        expect(defaultSlate(regular, post, t('2026-12-13T18:00:00Z'))).toEqual({ seasonType: 'regular', week: 15 });
    });

    test('Monday after Army-Navy opens on the postseason', () => {
        expect(defaultSlate(regular, post, t('2026-12-14T15:00:00Z'))).toEqual({ seasonType: 'postseason', week: null });
    });

    test('a quiet day between CFP rounds stays on the postseason', () => {
        expect(defaultSlate(regular, post, t('2027-01-05T18:00:00Z'))).toEqual({ seasonType: 'postseason', week: null });
    });

    test('mid-season is still the regular week', () => {
        expect(defaultSlate(regular, post, t('2026-12-05T20:00:00Z'))).toEqual({ seasonType: 'regular', week: 14 });
    });

    test('with no postseason on file, the last regular week', () => {
        expect(defaultSlate(regular, null, t('2026-12-20T18:00:00Z'))).toEqual({ seasonType: 'regular', week: 15 });
    });

    test('nothing on file at all', () => {
        expect(defaultSlate([], null, Date.now())).toBeNull();
    });
});

describe('postseasonKind', () => {
    const ids = new Set([401874295]);
    test('the bracket game id decides first', () => {
        expect(postseasonKind({ id: 401874295, seasonType: 'postseason', notes: 'Renamed' }, ids)).toBe('playoff');
    });
    test('notes cover rounds the bracket does not list yet', () => {
        expect(postseasonKind({ id: 1, seasonType: 'postseason',
            notes: 'College Football Playoff Semifinal at the Capital One Orange Bowl' }, ids)).toBe('playoff');
    });
    test('everything else in the postseason is a bowl', () => {
        expect(postseasonKind({ id: 2, seasonType: 'postseason', notes: 'Valero Alamo Bowl' }, ids)).toBe('bowl');
        expect(postseasonKind({ id: 3, seasonType: 'postseason', notes: null }, undefined)).toBe('bowl');
    });
    test('a regular-season game has no kind', () => {
        expect(postseasonKind({ id: 4, seasonType: 'regular', notes: 'College Football Playoff' }, ids)).toBeNull();
    });
});

describe('shapeGames with scheduled CFP placeholders', () => {
    const { shapeGames } = require('../modules/league-scoreboard');
    const ctx = { owners: {}, points: {}, teams: {}, ranks: {}, records: {}, lines: {}, nowMs: 0 };
    const ph = (slot) => ({ slot, round: 'quarterfinal', roundLabel: 'CFP Quarterfinal', bowlName: slot,
        startDate: '2027-01-01T17:00:00.000Z', sides: [{ teamId: null, label: 'X' }, { teamId: null, label: 'Y' }] });

    test('placeholders at the same kickoff keep a stable order by id', () => {
        const out = shapeGames([], ctx, [ph('QF4'), ph('QF2'), ph('QF3')]);
        expect(out.map(g => g.id)).toEqual(['cfp-QF2', 'cfp-QF3', 'cfp-QF4']);
    });
    test('with no placeholders, nothing changes', () => {
        expect(shapeGames([], ctx)).toEqual([]);
    });
    test('a league game when an owned team can still reach it, though no owner is drawn', () => {
        const owned = Object.assign({}, ctx, { owners: { 105: { userId: 'u1', name: 'Al' }, 112: { userId: 'u1', name: 'Al' } } });
        const [g] = shapeGames([], owned, [Object.assign(ph('QF2'), { contenders: [104, 105, 112] })]);
        expect(g.home.owner).toBeNull();
        expect(g.away.owner).toBeNull();
        expect(g.leagueGame).toBe(true);
        expect(g.contenderOwners).toEqual(['u1']);
    });
    test('no owned contender -> not a league game', () => {
        const [g] = shapeGames([], ctx, [Object.assign(ph('QF2'), { contenders: [104] })]);
        expect(g.leagueGame).toBe(false);
        expect(g.contenderOwners).toEqual([]);
    });
});
