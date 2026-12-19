const { dedupeGamesById, massCreateInputError, gamesResponseError, stripAbsentScores } = require('../modules/retrieve-games');

describe('dedupeGamesById', () => {
    it('removes games with duplicate ids (distinct object references)', () => {
        // Regression: two league teams can play each other, so the same game is
        // collected twice as separate objects. [...new Set(objects)] did NOT
        // dedupe these because Set keys on reference identity.
        const a = { id: 1, homeTeam: 'A' };
        const b = { id: 1, homeTeam: 'A' }; // same game, different object
        const c = { id: 2, homeTeam: 'B' };

        const result = dedupeGamesById([a, b, c]);

        expect(result).toHaveLength(2);
        expect(result.map(g => g.id)).toEqual([1, 2]);
    });

    it('keeps the first occurrence of each id', () => {
        const first = { id: 7, note: 'first' };
        const dup = { id: 7, note: 'second' };

        expect(dedupeGamesById([first, dup])).toEqual([{ id: 7, note: 'first' }]);
    });

    it('returns an empty array for empty input', () => {
        expect(dedupeGamesById([])).toEqual([]);
    });

    it('leaves an already-unique list unchanged', () => {
        const games = [{ id: 1 }, { id: 2 }, { id: 3 }];
        expect(dedupeGamesById(games)).toEqual(games);
    });
});

describe('massCreateInputError', () => {
    it('rejects a missing week for regular season (the dropdown-unselected case that crashed the server)', () => {
        expect(massCreateInputError('', 'regular')).toBe('week is required for regular-season requests');
        expect(massCreateInputError(undefined, 'regular')).toBe('week is required for regular-season requests');
    });

    it('rejects a missing seasonType', () => {
        expect(massCreateInputError('5', '')).toBe('seasonType is required');
        expect(massCreateInputError('', '')).toBe('seasonType is required');
    });

    it('allows a missing week for postseason (whole slate pulled in one call)', () => {
        expect(massCreateInputError('', 'postseason')).toBeNull();
        expect(massCreateInputError(undefined, 'postseason')).toBeNull();
    });

    it('passes valid inputs', () => {
        expect(massCreateInputError('5', 'regular')).toBeNull();
        expect(massCreateInputError('1', 'postseason')).toBeNull();
    });
});

describe('gamesResponseError', () => {
    it('flags a non-OK CFBD response and surfaces its message', () => {
        // What CFBD returns for an empty week: 400 + a JSON object, not an array.
        const body = { message: 'Validation Failed', details: { week: {} } };
        expect(gamesResponseError(false, 400, body)).toBe('CFBD 400: Validation Failed');
    });

    it('flags a non-array body even on a 200 (would otherwise be "not iterable")', () => {
        expect(gamesResponseError(true, 200, { unexpected: 'shape' })).toBe('CFBD request failed (200)');
    });

    it('falls back to a status message when there is no error message', () => {
        expect(gamesResponseError(false, 500, null)).toBe('CFBD request failed (500)');
    });

    it('passes a normal array of games', () => {
        expect(gamesResponseError(true, 200, [{ id: 1 }, { id: 2 }])).toBeNull();
        expect(gamesResponseError(true, 200, [])).toBeNull();
    });
});

describe('stripAbsentScores', () => {
    // The bug this exists for: CFBD /games reports no score until a game is
    // final, both ingest paths write the row wholesale, and the null landed on
    // top of the live score the /scoreboard poller had written — which the card
    // renderers read as "this game hasn't kicked off", kickoff time and all.
    it('drops null scores so they cannot overwrite a live score', () => {
        const game = {
            id: 501, completed: false,
            homePoints: null, awayPoints: null,
            homeLineScores: null, awayLineScores: null
        };

        stripAbsentScores(game);

        expect('homePoints' in game).toBe(false);
        expect('awayPoints' in game).toBe(false);
        expect('homeLineScores' in game).toBe(false);
        expect('awayLineScores' in game).toBe(false);
        expect(game.id).toBe(501);            // everything else is untouched
        expect(game.completed).toBe(false);
    });

    it('keeps a real score, including a shutout 0', () => {
        // 0 is a score, not an absence — `== null` and not falsiness is what
        // separates them, and a 0-0 first quarter is the common case.
        const game = {
            homePoints: 0, awayPoints: 0,
            homeLineScores: [0], awayLineScores: [0]
        };

        stripAbsentScores(game);

        expect(game).toEqual({
            homePoints: 0, awayPoints: 0,
            homeLineScores: [0], awayLineScores: [0]
        });
    });

    it('drops an undefined score as well as an explicit null', () => {
        const game = { homePoints: 31, awayPoints: undefined };

        stripAbsentScores(game);

        expect(game.homePoints).toBe(31);
        expect('awayPoints' in game).toBe(false);
    });

    it('returns the same object it was handed', () => {
        const game = { homePoints: null };
        expect(stripAbsentScores(game)).toBe(game);
    });
});
