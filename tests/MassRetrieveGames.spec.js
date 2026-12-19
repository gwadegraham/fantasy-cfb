// massRetrieveGames's failure contract: it answers { failed: <reason> } instead
// of undefined, so the scoring job can record WHY the slate didn't ingest. Dec
// 2026: seven failed nightly ingests went undiagnosed because the reason only
// reached a dyno log line that had rotated out by morning.
process.env.URL = 'http://test.local';

jest.mock('../modules/internal-api', () => {
    const actual = jest.requireActual('../modules/internal-api');
    return { ...actual, internalFetch: jest.fn() };
});

const { internalFetch } = require('../modules/internal-api');
const { massRetrieveGames } = require('../modules/retrieve-games');

function response(status, body) {
    return {
        status,
        json: () => (typeof body === 'string'
            ? Promise.reject(new SyntaxError('Unexpected token <'))
            : Promise.resolve(body))
    };
}

describe('massRetrieveGames', () => {
    beforeEach(() => internalFetch.mockReset());

    it('answers the route payload on a 201', async () => {
        const body = { newGames: [{ id: 1, week: 1 }], existingGames: [], remainingCalls: 900 };
        internalFetch.mockResolvedValue(response(201, body));
        await expect(massRetrieveGames(null, 'postseason')).resolves.toEqual(body);
    });

    it("answers the route's message and status when the ingest fails", async () => {
        internalFetch.mockResolvedValue(response(400, { message: 'CFBD 429: rate limited' }));
        await expect(massRetrieveGames(null, 'postseason'))
            .resolves.toEqual({ failed: 'CFBD 429: rate limited (HTTP 400)' });
    });

    it("names the status when the router answers an HTML page (Heroku H12/503)", async () => {
        internalFetch.mockResolvedValue(response(503, '<html>'));
        await expect(massRetrieveGames(7, 'regular'))
            .resolves.toEqual({ failed: 'HTTP 503 — non-JSON response body' });
    });

    // A rejected fetch used to throw straight out of here, aborting the whole
    // scoring pass instead of degrading to "score the stored games".
    it('degrades on a network error instead of throwing', async () => {
        internalFetch.mockRejectedValue(new Error('ECONNRESET'));
        await expect(massRetrieveGames(null, 'postseason'))
            .resolves.toEqual({ failed: 'request error: ECONNRESET' });
    });

    it('flags an unreadable 201 body as a failure', async () => {
        internalFetch.mockResolvedValue(response(201, '<html>'));
        await expect(massRetrieveGames(null, 'postseason'))
            .resolves.toEqual({ failed: 'HTTP 201 — unreadable response body' });
    });
});
