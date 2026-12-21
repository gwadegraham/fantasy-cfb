const { internalFetch, failureMessage } = require('./internal-api');
const { activeSeason } = require('./active-season');
const { seasonOrEmpty } = require('../public/season-of.js');

// Dedupes games by id. Two teams in the same league can play each other, so the
// same game gets collected twice; [...new Set(objects)] does NOT dedupe those
// because each API result is a distinct object reference.
function dedupeGamesById(games) {
    var seen = new Set();
    return games.filter(function (game) {
        if (seen.has(game.id)) {
            return false;
        }
        seen.add(game.id);
        return true;
    });
}

// Guards for the /games/week/mass-create route. Kept pure (no req/res/DB) so
// they can be unit-tested. Return an error message to send as a 400, or null
// when the request is good to process.

// A missing week/seasonType (e.g. the admin dropdown left unselected) must be
// rejected BEFORE calling CFBD: an empty week makes CFBD return a 400 JSON
// object instead of an array, and iterating that object throws "not iterable"
// — an unhandled rejection that crashes the Node process.
//
// seasonType is always required. A week is required for regular-season pulls (we
// fetch one week at a time), but NOT for postseason: CFBD returns the whole
// postseason slate in one call when week is omitted, and it can span several
// weeks (12-team CFP), so we pull every round at once.
function massCreateInputError(week, seasonType) {
    if (!seasonType) return 'seasonType is required';
    if (seasonType !== 'postseason' && !week) return 'week is required for regular-season requests';
    return null;
}

// Even with valid inputs the CFBD call can fail (rate limit, bad params, etc.),
// returning a non-OK status and a JSON object rather than a games array.
function gamesResponseError(responseOk, status, gameData) {
    if (!responseOk || !Array.isArray(gameData)) {
        // CFBD's status goes in alongside its message: a 429 and a 500 call for
        // different fixes, and the message alone ("Too many requests") doesn't
        // always say which it was.
        return (gameData && gameData.message)
            ? `CFBD ${status}: ${gameData.message}`
            : `CFBD request failed (${status})`;
    }
    return null;
}

// CFBD's /games carries a score only once a game is FINAL — an in-progress game
// comes back with `homePoints: null, awayPoints: null` and no lineScores. Both
// ingest paths write the CFBD row wholesale (`$set: game`), so those nulls land
// on top of the live score modules/scoreboard.js wrote minutes earlier off the
// /scoreboard endpoint, which DOES report in-progress scores.
//
// The damage is not a stale number, it's a card that reads as un-played: the
// renderers treat a null score on a not-completed game as "hasn't kicked off"
// and fall back to the kickoff time (public/userHome.js buildGameCard), so a
// game in the fourth quarter advertises a 7:00 PM start until the next poll.
// The league scoreboard blanks both scores under a running clock, and the
// re-score that follows the ingest books no win for the game (two nulls never
// compare greater, see modules/scoring-detectors.js).
//
// So: never let an absent value overwrite a present one. Deleting the key drops
// it from the $set, leaving whatever is already stored — which for a game that
// genuinely hasn't started is null anyway, and for a live one is the truth.
// The same reasoning the situation/lastPlay clear in routes/games.js applies
// from the other direction.
const LIVE_SCORE_FIELDS = ['homePoints', 'awayPoints', 'homeLineScores', 'awayLineScores'];

function stripAbsentScores(game) {
    LIVE_SCORE_FIELDS.forEach(function (field) {
        if (game[field] == null) delete game[field];
    });
    return game;
}

// Pauses before the 2nd and 3rd attempt of a game ingest. Sized for CFBD's
// blips, not a long outage: the weekend's 5xx runs on the live poller mostly
// cleared inside a minute, and a scoring job that waits much longer than that
// starts to overlap the next poller-driven rescore. Worst case adds ~20s of
// pauses plus two more 30s-capped requests to a job with no time limit of its own.
const INGEST_RETRY_DELAYS_MS = [5000, 15000];

function defaultSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// One POST to /games/week/mass-create. Answers { value } — the route payload,
// or a { failed } that is final — or { failed, retryable: true } when asking
// again could change the answer — any 5xx (our 502 for a CFBD outage, Heroku's 503 H12
// page) or a request that never got a response. A 4xx is a definite answer.
//
// On failure massRetrieveGames answers { failed: <reason> } rather than
// undefined, so the job report can say WHY the slate didn't ingest. Until Dec
// 2026 the reason only reached the dyno log, which Heroku keeps for ~1500
// lines — gone by morning — so seven failed nightly ingests went undiagnosed.
async function ingestOnce(week, seasonType) {
    const payload = { seasonType };
    if (week != null && week !== '') payload.week = String(week);

    let response;
    try {
        response = await internalFetch(`${process.env.URL}/games/week/mass-create`, {
            method: 'POST',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
    } catch (err) {
        const reason = `request error: ${err && err.message ? err.message : String(err)}`;
        console.log("Failed to save new games:", reason);
        return { failed: reason, retryable: true };
    }

    // Never JSON.parse a body we haven't confirmed is ours. What sits in
    // front of this API is not always this API: Heroku answers an H12 (30s
    // request timeout) or a 503 with an HTML error page, and parsing that
    // threw "Unexpected token '<'" straight out of massRetrieveGames —
    // killing doFullUpdate before scoring on 12-13 Sep 2026. The route is
    // batched now so it finishes well inside the ceiling, but the caller
    // should degrade rather than explode if it ever creeps back.
    if (response.status != 201) {
        const reason = await failureMessage(response);
        console.log("Failed to save new games:", reason);
        return response.status >= 500
            ? { failed: reason, retryable: true }
            : { value: { failed: reason } };
    }

    const dataToReturn = await response.json().catch(() => undefined);
    if (!dataToReturn) {
        return { value: { failed: 'HTTP 201 — unreadable response body' } };
    }
    console.log("New Games Successfully Saved");
    return { value: dataToReturn };
}

module.exports = {

    retrieveTeams: async () => {
        var response = await internalFetch(`${process.env.URL}/users/season/${activeSeason('football')}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });

        var allTeams = [];
        var uniqueTeams;
        var userData = await response.json();

        for (const user of userData) {
            for (const team of seasonOrEmpty(user, activeSeason('football')).teams || []) {
                allTeams.push(team.school);
            }
        }

        uniqueTeams = [...new Set(allTeams)];        
        return uniqueTeams;
    },

    // Ingest a whole slate in ONE CFBD call via the /games/week/mass-create
    // route. Regular season fetches a single week; postseason omits the week to
    // pull every CFP round at once. Returns { newGames, existingGames,
    // remainingCalls } — remainingCalls comes from CFBD's x-calllimit-remaining
    // header so callers can track the budget for free.
    massRetrieveGames: async (week, seasonType, { retryDelaysMs = INGEST_RETRY_DELAYS_MS, sleep = defaultSleep } = {}) => {
        // A transient failure is retried: each pause in retryDelaysMs buys one
        // more attempt. Weekend of 19-20 Dec 2026 both failed ingests were CFBD
        // outages (a 502, and a hang that ran our route into Heroku's 30s H12),
        // while the live pollers saw CFBD recover within seconds to minutes.
        for (let attempt = 1; ; attempt++) {
            const result = await ingestOnce(week, seasonType);
            if (!result.retryable) return result.value;
            if (attempt > retryDelaysMs.length) {
                return { failed: attempt > 1 ? `${result.failed} — after ${attempt} attempts` : result.failed };
            }
            const delay = retryDelaysMs[attempt - 1];
            console.log(`Game ingest attempt ${attempt} failed (${result.failed}); retrying in ${delay / 1000}s`);
            await sleep(delay);
        }
    },

    retrieveGameBySeasonWeekTeam: async (season, week, team) => {
        var gamePromise = await internalFetch(process.env.URL + `/games/seasonType/${season}/week/${week}/team/${team.id}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json'
            }
        });
    
        var game = await gamePromise;
        var response = await game.json();

        // The route answers "no game this week" with 200 + [], so a non-200 here
        // is a real failure (500 / network) rather than an empty slate.
        if (game.status == 200) {
            return response;
        }

        console.error(`Could not load games for ${team.school}: ${response.message}`);
        return [];
    },

    // Exported for testing.
    dedupeGamesById: dedupeGamesById,
    massCreateInputError: massCreateInputError,
    gamesResponseError: gamesResponseError,
    stripAbsentScores: stripAbsentScores,
    LIVE_SCORE_FIELDS: LIVE_SCORE_FIELDS,
    INGEST_RETRY_DELAYS_MS: INGEST_RETRY_DELAYS_MS
};