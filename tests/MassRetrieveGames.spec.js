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

// No real pauses in tests: each retry calls this instead of setTimeout.
const sleep = jest.fn(() => Promise.resolve());
const quick = { sleep };

describe('massRetrieveGames', () => {
    beforeEach(() => { internalFetch.mockReset(); sleep.mockClear(); });

    it('answers the route payload on a 201', async () => {
        const body = { newGames: [{ id: 1, week: 1 }], existingGames: [], remainingCalls: 900 };
        internalFetch.mockResolvedValue(response(201, body));
        await expect(massRetrieveGames(null, 'postseason', quick)).resolves.toEqual(body);
        expect(internalFetch).toHaveBeenCalledTimes(1);
    });

    // A 4xx is a definite answer (bad params, CFBD's 429): asking again
    // straight away can't change it, and every retry is a billable CFBD call.
    it("answers the route's message and status on a 4xx, without retrying", async () => {
        internalFetch.mockResolvedValue(response(400, { message: 'CFBD 429: rate limited' }));
        await expect(massRetrieveGames(null, 'postseason', quick))
            .resolves.toEqual({ failed: 'CFBD 429: rate limited (HTTP 400)' });
        expect(internalFetch).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
    });

    it('flags an unreadable 201 body as a failure, without retrying', async () => {
        internalFetch.mockResolvedValue(response(201, '<html>'));
        await expect(massRetrieveGames(null, 'postseason', quick))
            .resolves.toEqual({ failed: 'HTTP 201 — unreadable response body' });
        expect(internalFetch).toHaveBeenCalledTimes(1);
    });

    describe('retries a transient failure', () => {
        // 20 Dec 2026, 23:00 CT: the route answered 502 for CFBD's own 502.
        it('recovers when CFBD comes back on the second attempt', async () => {
            const body = { newGames: [], existingGames: [{ id: 2, week: 1 }], remainingCalls: 800 };
            internalFetch
                .mockResolvedValueOnce(response(502, { message: 'CFBD request failed (502)' }))
                .mockResolvedValueOnce(response(201, body));
            await expect(massRetrieveGames(null, 'postseason', quick)).resolves.toEqual(body);
            expect(internalFetch).toHaveBeenCalledTimes(2);
            expect(sleep).toHaveBeenCalledWith(5000);
        });

        // 20 Dec 2026, 06:00 CT: CFBD hung, the route ran into Heroku's 30s
        // ceiling, and the router answered its 503 HTML page.
        it("retries Heroku's 503 timeout page", async () => {
            internalFetch
                .mockResolvedValueOnce(response(503, '<html>'))
                .mockResolvedValueOnce(response(201, { newGames: [], existingGames: [] }));
            await expect(massRetrieveGames(7, 'regular', quick))
                .resolves.toEqual({ newGames: [], existingGames: [] });
            expect(internalFetch).toHaveBeenCalledTimes(2);
        });

        // A rejected fetch used to throw straight out of here, aborting the
        // whole scoring pass instead of degrading to "score the stored games".
        it('retries a network error instead of throwing', async () => {
            internalFetch
                .mockRejectedValueOnce(new Error('ECONNRESET'))
                .mockResolvedValueOnce(response(201, { newGames: [], existingGames: [] }));
            await expect(massRetrieveGames(null, 'postseason', quick))
                .resolves.toEqual({ newGames: [], existingGames: [] });
        });

        it('gives up after three attempts and says so, with the last reason', async () => {
            internalFetch
                .mockResolvedValueOnce(response(502, { message: 'CFBD request failed (502)' }))
                .mockRejectedValueOnce(new Error('ECONNRESET'))
                .mockResolvedValueOnce(response(503, '<html>'));
            await expect(massRetrieveGames(null, 'postseason', quick))
                .resolves.toEqual({ failed: 'HTTP 503 — non-JSON response body — after 3 attempts' });
            expect(internalFetch).toHaveBeenCalledTimes(3);
            expect(sleep.mock.calls).toEqual([[5000], [15000]]);
        });

        it('stops retrying once an attempt answers a definite 4xx', async () => {
            internalFetch
                .mockResolvedValueOnce(response(502, { message: 'CFBD request failed (502)' }))
                .mockResolvedValueOnce(response(400, { message: 'CFBD 429: rate limited' }));
            await expect(massRetrieveGames(null, 'postseason', quick))
                .resolves.toEqual({ failed: 'CFBD 429: rate limited (HTTP 400)' });
            expect(internalFetch).toHaveBeenCalledTimes(2);
        });

        it('makes one attempt and reports it plainly when retries are off', async () => {
            internalFetch.mockRejectedValue(new Error('ECONNRESET'));
            await expect(massRetrieveGames(null, 'postseason', { retryDelaysMs: [], sleep }))
                .resolves.toEqual({ failed: 'request error: ECONNRESET' });
            expect(internalFetch).toHaveBeenCalledTimes(1);
        });
    });
});
