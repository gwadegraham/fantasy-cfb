const { internalFetch, failureMessage } = require('./internal-api');
const { activeSeason } = require('./active-season');
const { resolveConfig, MODELS, engagementForSeason, ruleEnabled, overridesFromDoc } = require('./scoring-defaults');
const { CONDITIONS, buildContext } = require('./scoring-detectors');
const { HOOPS_CONDITIONS, buildHoopsContext } = require('./hoops-detectors');
const { factsForGame } = require('./cfp-bracket');
const { resolveCaptain, captainWeeklyBonus } = require('./captain');
const captainWeeks = require('./captain-weeks');
const { seasonOrEmpty } = require('../public/season-of.js');
const ScoringConfig = require('../models/scoringConfig');
// Configure API key authorization: ApiKeyAuth
const CFBD_API_KEY = process.env.CFBD_API_KEY;
var cfb = require('cfb.js');
var defaultClient = cfb.ApiClient.instance;
var ApiKeyAuth = defaultClient.authentications['ApiKeyAuth'];
ApiKeyAuth.apiKey = CFBD_API_KEY;

var rankingsApi = new cfb.RankingsApi();

// On the first scoring run of a new season, freeze the previous season's config
// so past-season "Why these points?" breakdowns stay accurate even if the
// commissioner later changes point values. Idempotent: skips if already frozen.
//
// Latched PER SEASON, not per process. It used to be a bare boolean, which was
// fine while a season rollover was also a dyno restart — the restart cleared
// it. Since #312 a rollover is a database write that every dyno picks up within
// a minute WITHOUT restarting, so a long-lived dyno would carry a latch set in
// the old season straight through the flip and never freeze the season it just
// left. Heroku's daily dyno cycling would usually hide that, which is worse
// than it failing outright.
var _frozenFor = null;
// Caches shared ACROSS requests on this dyno, with a TTL.
//
// updateAllTeamScores scores one team per HTTP request — 138 of them — and
// calculateTeamScores built a fresh ranking cache for each. So the same handful
// of poll documents were re-read once per team: measured at 16 internal calls to
// score one team, 12 of them the identical /rankings reads, and 2208 calls for
// the pass. Over the M0 tier (which meters bytes and throttles around 100 ops/s)
// that is ~7.6 minutes of sustained self-inflicted load, and it is what put the
// cluster at ~85 queries/s on a Saturday evening.
//
// A TTL rather than a plain Map because these DO change: the rankings job writes
// a new poll each week, an admin can edit a scoring config, and the postseason
// 'latest' lookup moves. Bounded staleness is the point — long enough to collapse
// one pass, short enough that the next pass sees new data.
//
// Deliberately NOT inside getRankingsForGame / getBracketForGame: those document
// that a caller passing no cache always re-reads, and tests/ScoringRankings.spec.js
// pins it. The sharing happens by handing the hot call site a persistent map
// instead of a throwaway one, so their contract is untouched.
const SCORING_CACHE_TTL_MS = Number(process.env.SCORING_CACHE_TTL_MS || 60000);

// Map-like, so it drops straight into the existing `cache` parameter.
function ttlMap(ttlMs) {
    const store = new Map();
    return {
        has(k) {
            const hit = store.get(k);
            if (!hit) return false;
            if (Date.now() - hit.at > ttlMs) { store.delete(k); return false; }
            return true;
        },
        get(k) { const hit = store.get(k); return hit ? hit.value : undefined; },
        set(k, v) { store.set(k, { at: Date.now(), value: v }); return this; },
        clear() { store.clear(); },
        get size() { return store.size; }
    };
}

// One per concern so a config edit can drop configs without discarding polls.
const _sharedRankingCache = ttlMap(SCORING_CACHE_TTL_MS);
const _sharedConfigCache = ttlMap(SCORING_CACHE_TTL_MS);

var _freezeInFlight = new Map();
// After a failure, wait before trying again. Latching only on success is right —
// a blip must not disable the freeze for the life of the dyno — but retrying on
// EVERY scoring pass makes each one pay the full Mongo buffering timeout while
// the database is unreachable, which is exactly when scoring can least afford
// it. Retry, just not hot.
var _freezeFailedAt = new Map();
// Read per call, not captured at require time, so it can be tuned without a
// restart (and asserted in tests).
function freezeRetryMs() {
    return Number(process.env.FREEZE_RETRY_MS) || 5 * 60 * 1000;
}
async function freezePriorSeasonConfig(currentYear) {
    const year = Number(currentYear);
    // A null/NaN season would stamp a junk configBySeason key into EVERY
    // league's config, permanently — reachable now that activeSeason() can
    // legitimately return null. Note Number(null) is 0, which IS finite and
    // slipped a finiteness-only check straight through to a priorYear of "-1";
    // so this checks a plausible YEAR, the same range routes/seasons.js and
    // scripts/set-season.js enforce.
    if (currentYear == null || !Number.isFinite(year) || year < 2000 || year > 2100) {
        console.error(`freezePriorSeasonConfig: refusing to freeze against season ${JSON.stringify(currentYear)}`);
        return;
    }
    const key = String(year);
    if (_frozenFor === key) return;
    // Keyed by season: a failure freezing 2026 must not defer the FIRST attempt
    // at 2027, which is exactly the rollover window this guard exists to cover.
    const failedAt = _freezeFailedAt.get(key);
    if (failedAt && (Date.now() - failedAt) < freezeRetryMs()) return;

    // Share one in-flight run rather than latching optimistically. The nightly
    // job and the 30s live poller can both be scoring at once, so two callers
    // arrive here concurrently; the latch used to be set BEFORE the await,
    // which let the second proceed against a half-written freeze.
    // Also keyed by season. One shared slot let two callers on DIFFERENT seasons
    // (nightly job on the old, poller on the new) both proceed, then whichever
    // settled first discarded the other's guard.
    if (_freezeInFlight.has(key)) return _freezeInFlight.get(key);

    const promise = (async () => {
        const priorYear = String(year - 1);
        const docs = await ScoringConfig.find({});
        for (const doc of docs) {
            if (doc.configBySeason && doc.configBySeason[priorYear]) continue;
            // A config with no model can't be saved (the schema requires it),
            // and one throw here stopped the loop, so every league after it went
            // unfrozen and the error repeated on every scoring pass. Skip it,
            // by name. Saving the league's scoring rules once fills the model in.
            if (!doc.model) {
                console.error(`freezePriorSeasonConfig: skipping ${doc.league} — its scoring config has no model; save its scoring rules to fix`);
                continue;
            }
            if (!doc.configBySeason) doc.configBySeason = {};
            doc.configBySeason[priorYear] = {
                model: doc.model,
                values: doc.values ? JSON.parse(JSON.stringify(doc.values)) : {},
                combineMode: doc.combineMode,
                disabled: (doc.disabled || []).slice(),
                enabled: (doc.enabled || []).slice(),
                ...(doc.powerConferences ? { powerConferences: doc.powerConferences.slice() } : {})
            };
            doc.markModified('configBySeason');
            await doc.save();
            console.log(`Froze ${doc.league} scoring config for ${priorYear}`);
        }
    })();

    _freezeInFlight.set(key, promise);
    try {
        await promise;
        // Latched only on SUCCESS. Armed up front, a single connection blip —
        // or a validation error partway through the loop, leaving later leagues
        // unfrozen — disabled the freeze for the life of the dyno, and the next
        // point-value change would silently rewrite how the prior season
        // rescores. That is the exact outcome this function exists to prevent.
        _frozenFor = key;
        _freezeFailedAt.delete(key);
    } catch (err) {
        _freezeFailedAt.set(key, Date.now());
        console.error(`freezePriorSeasonConfig failed (non-fatal, retrying in ${Math.round(freezeRetryMs() / 1000)}s):`, err.message);
    } finally {
        _freezeInFlight.delete(key);
    }
}

module.exports= {

    updateCumulativeScores: async function() {
        // Resolved ONCE per pass. The cache re-primes every 60s, and this
        // function awaits an HTTP fetch and a PATCH per manager — so re-reading
        // it per use lets a season rollover land mid-pass and tear the pass in
        // half (fetch 2026's managers, then look them up under 2027).
        const year = activeSeason('football');
        var response = await internalFetch(`${process.env.URL}/users/season/${year}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });

        var userData = await response.json();

        for (const user of userData) {
            function score(item){
                return typeof item.score === 'number' ? item.score : 0;
              }

              function sum(prev, next){
                return prev + next;
              }

            // Seed reduce with 0 so users with no weekly scores yet (new users
            // / start of season) return 0 instead of throwing "Reduce of empty
            // array with no initial value" and aborting the whole loop.
            var weeklyScore = seasonOrEmpty(user, year).weeklyScore || [];
            var totalScore = weeklyScore.map(score).reduce(sum, 0);
            // Awaited: un-awaited, this whole step resolved before a single
            // cumulativeScore had actually been written, so the job moved on to
            // team scores (and reported success) with the writes still in flight —
            // and a rejected one had nowhere to go but the process.
            await updateUserCumulativeScore(user._id, totalScore, year);
        }
    },

    // Folds each league's head-to-head win/tie bonuses into the stored weekly
    // scores. MUST run after updateScores (a week's result needs every manager's
    // total) and before updateCumulativeScores (which sums the bonus into
    // cumulativeScore). Goes through the API like every other scoring step so it
    // works both in-process and from a standalone job run. See the handler in
    // routes/scores.js for the idempotency guarantees.
    applyH2HBonuses: async function() {
        const response = await internalFetch(`${process.env.URL}/scores/h2h-bonus`, {
            method: 'POST',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: JSON.stringify({ season: activeSeason('football') }),
        });

        const data = await response.json();
        if (response.status == 200) {
            console.log("✅ H2H bonuses applied", JSON.stringify(data.leagues || []));
        } else {
            // console.error, not log. This is the UNATTENDED path — the nightly
            // and live-flush jobs reach H2H through here — and it deliberately
            // carries on into updateCumulativeScores rather than aborting the
            // pass. That means a failure here is invisible unless it is loud:
            // the run still reports success, and no JobRun records the miss.
            // The body carries the reason; the status alone never did.
            console.error(`❌ H2H bonuses could not be applied | ${response.status} | ${(data && data.message) || 'no message'}`);
        }
        return data;
    },

    // `season` here is the seasonType ('regular' | 'postseason'), NOT the year.
    // The year is `scoringYear` below.
    updateScores: async function(season, week) {
        // Resolved ONCE per pass, and threaded from here down. This pass runs
        // for minutes (an HTTP fetch per team, a PATCH per manager) while the
        // season cache re-primes every 60s, so re-reading it per use let a
        // rollover tear a single pass across two seasons: managers fetched for
        // 2026, then looked up under 2027 — which resolves to {} for everyone,
        // scores every manager 0, and 404s every write.
        const scoringYear = activeSeason('football');
        await freezePriorSeasonConfig(scoringYear);

        // One ranking cache per call: every game in the week shares its poll doc
        // instead of re-reading it from Mongo per game.
        var rankingCache = new Map();
        var response = await internalFetch(`${process.env.URL}/users/season/${scoringYear}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });

        var userData = await response.json();
        var configByLeague = {};

        // Every rostered team's game for this week, in ONE request.
        //
        // This loop used to fetch per rostered team, sequentially:
        // 120 team-slots in 2026 -> 120 round trips, 7.98s. The union of those
        // same slots is 69 distinct teams and 55 games, and the batched route
        // answers it in 0.44s. The cost was never the bytes — 69KB across the
        // 120 replies against 32KB for the one — it was 120 sequential HTTP
        // round trips, each one a request through Express, Mongoose and an M0
        // connection before the next could start.
        //
        // Deduplicated on purpose: the two leagues draft overlapping teams, so
        // 120 slots collapse to 69 ids and a game shared by two rostered teams
        // is fetched once, not twice.
        var gamesByTeam = await fetchWeekGamesByTeam(season, week, scoringYear, userData);

        for (const user of userData) {
            var score = 0;
            var teamScores = new Array();
            // The season this pass is scoring — the same one the fetch above
            // asked for. Named rather than indexed: the route $elemMatch's it
            // into a one-element array, and reading index 0 quietly depended on
            // that projection staying exactly as it is.
            var userSeason = seasonOrEmpty(user, scoringYear);

            if (!configByLeague[user.league]) {
                configByLeague[user.league] = await getScoringConfig(user.league);
            }
            var cfg = configByLeague[user.league];

            for (const team of userSeason.teams || []) {
                // A map lookup now, not a round trip. Same shape the per-team
                // route returned: the games this team played that week, home or
                // away, and an empty array when it was idle.
                var teamGames = gamesByTeam.get(String(team.id)) || [];

                for (const game of teamGames) {
                    var teamScore = 0;

                    // Pass the full resolved config (model + combineMode +
                    // values + disabled) so commissioner structure changes
                    // are honored, not just point values.
                    if (cfg.model == "claunts") {
                        teamScore = await module.exports.calculateScoreV1(team.id, game, week, scoringYear, cfg, rankingCache);
                    } else if (cfg.model == "graham") {
                        teamScore = await module.exports.calculateScoreV2(team.id, game, week, scoringYear, cfg, rankingCache);
                    }

                    score += teamScore;

                    var teamScoreObject = {
                        "team": team.school,
                        "teamId": team.id,
                        "gameId": game.id,
                        "score": teamScore
                    };

                    teamScores.push(teamScoreObject);
                }
            }

            // Captain (weekly N×) for opted-in leagues — regular season only
            // (the postseason self-selects your teams). Resolved PER SEASON: a
            // season with no engagement entry is off, so scoring/rescoring a
            // season the mode was never enabled for adds nothing (and enabling
            // it for one season never touches another). Existing classic leagues
            // are likewise unchanged.
            var seasonEng = engagementForSeason(cfg.engagementBySeason, scoringYear);
            var captainTeamId = null, captainBonus = 0;
            // ...and not in a no-Captain week (title week when the league
            // turns it off, Army–Navy always: modules/captain-weeks.js).
            if (seasonEng.captainEnabled && season !== "postseason"
                && !(await captainWeeks.captainOffWeeksFor(scoringYear, seasonEng)).has(Number(week))) {
                var priorWeekly = (userSeason.weeklyScore || [])
                    .filter(e => e.season !== "postseason" && parseInt(e.week) < parseInt(week));
                captainTeamId = resolveCaptain(userSeason.captains, week, userSeason.teams, priorWeekly);
                captainBonus = captainWeeklyBonus(teamScores, captainTeamId, seasonEng.captainMultiplier);
                score += captainBonus;
            }

            var scoreObject = {
                "week": week,
                "score": score,
                "scoreByTeam": teamScores
            };
            // Recorded whenever it moved the score: the pages split it back
            // across the captained team's games (league-scoreboard
            // captainShare, team.js ownerPointsFor). It is never negative —
            // a penalised loss is not doubled (captainWeeklyBonus).
            if (captainTeamId != null && captainBonus !== 0) {
                scoreObject.captainTeamId = captainTeamId;
                scoreObject.captainBonus = captainBonus;
            }

            if ((season == "postseason")) {
                scoreObject["season"] = season;

                // Key postseason entries by (season, week), not season alone, so
                // multiple postseason weeks accumulate as separate entries rather
                // than each call overwriting the previous one. (CFBD currently
                // packs the FBS postseason into a single week, so today this only
                // ever creates one entry — it's a safeguard against a future
                // multi-week postseason.)
                var postWeek = parseInt(scoreObject.week);
                if (await userSeason.weeklyScore.some(e => e.season === "postseason" && e.week === postWeek)) {
                    var spliceIndex = userSeason.weeklyScore.findIndex(x => x.season === "postseason" && x.week === postWeek);
                    userSeason.weeklyScore.splice(spliceIndex, 1, scoreObject);
                    await updateUser(user._id, userSeason.weeklyScore, scoringYear);
                } else {
                    userSeason.weeklyScore.push(scoreObject);
                    await updateUser(user._id, userSeason.weeklyScore, scoringYear);
                }
            } else if (await userSeason.weeklyScore.some(e => e.season !== "postseason" && e.week === parseInt(scoreObject.week))) {
                // Match regular weeks only (exclude postseason entries), so a
                // regular week N never clobbers a postseason entry that shares
                // the same week number.
                var spliceIndex = userSeason.weeklyScore.findIndex(x => x.season !== "postseason" && x.week === parseInt(scoreObject.week));
                userSeason.weeklyScore.splice(spliceIndex, 1, scoreObject);
                await updateUser(user._id, userSeason.weeklyScore, scoringYear);
            } else if (userSeason.weeklyScore.length == 0){
                // First score of the season: weeklyScore is an array field, so
                // wrap the object rather than storing a bare object.
                await updateUser(user._id, [scoreObject], scoringYear);
            } else {
                userSeason.weeklyScore.push(scoreObject);
                await updateUser(user._id, userSeason.weeklyScore, scoringYear);
            }

            
        }
    },

    calculateTeamScores: async function (season, teamId, teamName) {
        // The SHARED cache, not a per-call one. This function runs once per team
        // per HTTP request, so a throwaway map meant every team re-read the same
        // polls — see the note on _sharedRankingCache.
        var rankingCache = _sharedRankingCache;

        var cumulativeScoreV1 = 0;
        var cumulativeScoreV2 = 0;
        var weeklyScores = [];

        // Team scores track both leagues, so load each league's config. Through
        // the shared cache: two HTTP reads per team is 276 for the pass, for two
        // documents that change when an admin edits them.
        var clauntsCfg = await cachedScoringConfig('claunts-league');
        var grahamCfg = await cachedScoringConfig('graham-league');

        var gamesPromise = await internalFetch(process.env.URL + `/games/season/${season}/teamId/${teamId}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json'
            }
        });

        var games = await gamesPromise;
        var response = await games.json();

        if (games.status == 200) {
            for (const game of response) {
                var gameScoreV1 = 0;
                var gameScoreV2 = 0;

                gameScoreV1 = await module.exports.calculateScoreV1(teamId, game, game.week, season, clauntsCfg, rankingCache);
                gameScoreV2 = await module.exports.calculateScoreV2(teamId, game, game.week, season, grahamCfg, rankingCache);

                cumulativeScoreV1 += gameScoreV1;
                cumulativeScoreV2 += gameScoreV2;

                var weekScoreObject = {
                    "week": game.week,
                    "seasonType": game.seasonType,
                    "scoreV1": gameScoreV1,
                    "scoreV2": gameScoreV2
                };

                weeklyScores.push(weekScoreObject);
            }
        } else {
            console.log(response.message);
        }

        weeklyScores.sort((a, b) => b.seasonType.localeCompare(a.seasonType) || a.week - b.week);

        var scoreUpdateObject = {
            "weeklyScore": weeklyScores,
            "cumulativeScoreV1": cumulativeScoreV1,
            "cumulativeScoreV2": cumulativeScoreV2
        };

        var response = await module.exports.updateTeamScoresWithYear(season, teamId, scoreUpdateObject);

        // Guarded: updateTeamScoresWithYear used to resolve to `undefined` on a
        // failed PATCH, so this line threw a TypeError, which rejected up through
        // the /calculate-team-score handler — an async Express 4 handler, which
        // does not catch that. Unhandled rejection, process gone, in the middle of
        // a 138-team loop.
        if (response && response.status == 200) {
            return response;
        }
        return { status: (response && response.status) || 500, updatedTeam: null };
    },

    // Scoring for the Claunts league (claunts model). `cfg` may be a flat point-
    // values object (back-compat with callers/tests that only tune values) or a
    // fully-resolved config { model, combineMode, values, disabled }.
    calculateScoreV1: async function (team, data, week, season = activeSeason('football'), cfg = MODELS.claunts.defaults, cache) {
        var rankings = await getRankingsForGame(data, week, season, cache);
        var bracket = await getBracketForGame(data, season, cache);
        return evaluate('claunts', team, data, rankings, normalizeCfg('claunts', cfg), bracket);
    },

    // Scoring for the Graham league (graham model). See calculateScoreV1 re: cfg.
    calculateScoreV2: async function (team, data, week, season = activeSeason('football'), cfg = MODELS.graham.defaults, cache) {
        var rankings = await getRankingsForGame(data, week, season, cache);
        var bracket = await getBracketForGame(data, season, cache);
        return evaluate('graham', team, data, rankings, normalizeCfg('graham', cfg), bracket);
    },

    updateTeamScores: async function (teamId, scoreUpdate) {
    
        var requestBody = {
            "weeklyScore": scoreUpdate.weeklyScore,
            "cumulativeScoreV1": scoreUpdate.cumulativeScoreV1,
            "cumulativeScoreV2": scoreUpdate.cumulativeScoreV2,
            };
    
        const response = await internalFetch(`${process.env.URL}/teams/${teamId}`, {
            method: 'PATCH',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: JSON.stringify(requestBody),
        });

        return readTeamWrite(response, teamId);
    },
    
    updateTeamScoresWithYear: async function (season, teamId, scoreUpdate) {
    
        var requestBody = {
            "weeklyScore": scoreUpdate.weeklyScore,
            "cumulativeScoreV1": scoreUpdate.cumulativeScoreV1,
            "cumulativeScoreV2": scoreUpdate.cumulativeScoreV2,
            };
    
        const response = await internalFetch(`${process.env.URL}/teams/${teamId}/${season}`, {
            method: 'PATCH',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: JSON.stringify(requestBody),
        });

        return readTeamWrite(response, teamId);
    }
};

// Shared tail of both team-score writes. ALWAYS resolves to a { status } object —
// it used to resolve to `undefined` on a failed PATCH, which is what turned a
// failed write into a TypeError and then an unhandled rejection. A junk body
// can't reject here either.
async function readTeamWrite(response, teamId) {
    if (response.status == 200) {
        let data = null;
        try { data = await response.json(); } catch (err) { /* body isn't the point on success */ }
        return { status: response.status, updatedTeam: data };
    }
    console.error(`❌ Failed to write scores for team ${teamId}: ${await failureMessage(response)}`);
    return { status: response.status, updatedTeam: null };
}

// Both user write helpers below used to end in an un-awaited
// `response.json().then(...)` with no .catch. A non-JSON body — Heroku's H12 /
// 503 page during a long run — made that an unhandled rejection, which with no
// process-level handler exits Node mid-pass. See failureMessage().
//
// They now await the read, can't reject on a junk body, and log a FAILED write at
// error level instead of quietly at log level. Returning a boolean so a caller
// can tell a landed write from a lost one.

// `season` is the year the calling pass resolved. It MUST be sent: this write
// goes over HTTP to the public hostname, so it lands on whichever dyno the
// router picks, and each dyno re-primes its season cache on its own 60s phase.
// Without it the receiving dyno re-derives the season independently, and a
// rollover mid-pass lands 2026-derived scores in the 2027 entry (or 404s every
// write). Resolving once per pass fixes only the sending half.
async function updateUser(userId, scoreUpdate, season) {

    var requestBody = JSON.stringify({
        weeklyScore: scoreUpdate,
        isUpdated: true,
        season: season
    });

    const response = await internalFetch(`${process.env.URL}/users/` + userId, {
            method: 'PATCH',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: requestBody,
        });

    if (response.status == 200) {
        console.log(`✅ Successfully updated User ${userId} with new weeklyScore`);
        return true;
    }
    console.error(`❌ Failed to write weeklyScore for user ${userId}: ${await failureMessage(response)}`);
    return false;
}

// See updateUser: the season travels with the write.
async function updateUserCumulativeScore(userId, cumulativeScore, season) {
    const response = await internalFetch(`${process.env.URL}/users/` + userId, {
            method: 'PATCH',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                cumulativeScore: cumulativeScore,
                isUpdated: true,
                season: season
            }),
        });

    if (response.status == 200) {
        console.log(`Update User ${userId} with new cumulativeScore:`, cumulativeScore);
        return true;
    }
    console.error(`❌ Failed to write cumulativeScore for user ${userId}: ${await failureMessage(response)}`);
    return false;
}



// Every rostered team's games for one week, keyed by team id, in one request.
//
// Replaces a fetch per rostered team. It asks the BATCHED route
// (GET /games/seasonType/:type/week/:week/teams?ids=...), which shares the same
// GAME_READ_FIELDS projection as the per-team route — including
// conferenceGame / homeConference / awayConference, which have no UI and exist
// only because scoring-detectors.js reads them to decide conference wins and
// non-P5 upsets. Anything that drops those from the projection silently banks
// the wrong rule here rather than throwing; see the note on GAME_READ_FIELDS in
// routes/games.js.
//
// `seasonType` is 'regular' | 'postseason'; `year` is the season being scored,
// passed EXPLICITLY rather than left to the route's activeSeason() default.
// This pass runs for minutes while the season cache re-primes every 60s, and a
// rollover mid-pass would otherwise have the route answer for a different year
// than the managers were fetched for — the same tear scoringYear exists to
// prevent everywhere else.
//
// A failed batch THROWS. The per-team loop it replaces logged and carried on,
// which cost that one team its points; one failure here would instead leave
// every manager with an empty map, score the whole league 0, and write those
// zeros over real totals with clean job logs. Same reasoning as
// getScoringConfig below: a load that did not load is not an empty result.
//
// Note what that costs, because it is the OPPOSITE of the policy stated in
// modules/score-update.js:341 and :384. Nothing there catches updateScores, so
// a throw here skips applyH2HBonuses, updateCumulativeScores,
// updateAllTeamScores, updateAllTeamRecords, the betting refresh and parlay
// resolution for that run — the passes those comments were written to protect
// after the 12-13 Sep 2026 outage froze standings for two days.
//
// Three paths, not one, and the first is the widest:
//   - the TRAILING-WEEK call runs BEFORE the postseason ingest and before the
//     postseason scoring loop, so a throw there costs the entire postseason
//     pass, not just a later week;
//   - the postseason loop itself is partial — a throw on week 2 leaves week 1
//     written and everything after it skipped;
//   - runLiveUpdate calls this with no catch either, so a transient failure
//     fails the whole 30s tick INCLUDING maybeFlushCompletions. Under the old
//     per-team loop that same blip cost one team its points for one tick.
//
// The abort is at least loud: modules/score-job.js catches, writes a JobRun with
// status 'error' and emails, then rethrows. It is not a silent seam.
//
// Deliberate, and the reasoning differs from the ingest case those comments
// cover. There, the games were already in Mongo and still fully scoreable, so
// degrading lost nothing. Here the input to scoring is what failed, so carrying
// on does not produce a degraded result — it produces a confidently wrong one.
// Stale standings are recoverable by re-running; zeros written over real totals
// are not obviously wrong to anyone reading them.
async function fetchWeekGamesByTeam(seasonType, week, year, userData) {
    // Resolved through seasonOrEmpty, exactly as the scoring loop does, so the
    // map's keys are the same set the loop looks up. (The /users/season/:year
    // route $elemMatch's a single season in, but keying off that would quietly
    // depend on the projection staying as it is.)
    const ids = [...new Set(
        (userData || [])
            .flatMap(u => seasonOrEmpty(u, year).teams || [])
            .map(t => t && t.id)
            .filter(id => id != null)
    )];

    const byTeam = new Map(ids.map(id => [String(id), []]));
    if (!ids.length) return byTeam;

    // Collected across every chunk BEFORE anything is mapped to a team, keyed by
    // game id so a game seen twice is stored once.
    //
    // That matters only once there is more than one chunk, which is exactly the
    // case the chunking exists for. A game between two rostered teams that land
    // in DIFFERENT chunks comes back from both requests — the first matches it on
    // homeId, the second on awayId — and mapping each response as it arrived
    // pushed it onto both teams twice, doubling that week's points for both
    // managers. models/game.js keeps a unique index on `id` for precisely this
    // failure ("a second doc with the same id DOUBLES that team's score for the
    // week"); duplicating in application code puts it back where that index
    // cannot see it.
    const gamesById = new Map();

    // The route rejects more than 200 ids. Two leagues are 69 distinct teams
    // today, but a third league must not turn every scoring run into a 400.
    const CHUNK = 200;
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        // `season` is omitted rather than sent as the string "null" when the
        // active season will not resolve: the route casts it to a Number, and
        // "null" is a CastError and a 500 where an absent param just falls back
        // to activeSeason(). A null scoring season is broken further upstream
        // anyway; this keeps it from turning into an aborted run here.
        const seasonParam = year == null ? '' : `season=${encodeURIComponent(year)}&`;
        const url = `${process.env.URL}/games/seasonType/${seasonType}/week/${week}/teams`
            + `?${seasonParam}ids=${encodeURIComponent(chunk.join(','))}`;

        let res, games;
        try {
            res = await internalFetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } });
        } catch (err) {
            throw new Error(`Could not load week ${week} games for scoring: ${err.message}`);
        }
        if (res.status != 200) {
            throw new Error(`Could not load week ${week} games for scoring: ${await failureMessage(res)}`);
        }
        try {
            games = await res.json();
        } catch (err) {
            throw new Error(`Could not load week ${week} games for scoring: ${err.message}`);
        }
        if (!Array.isArray(games)) {
            throw new Error(`Could not load week ${week} games for scoring: expected an array of games`);
        }

        for (const game of games) {
            // A game with no id cannot be deduplicated, so it is kept rather
            // than collapsed onto its neighbours under a shared `undefined`.
            const key = (game && game.id != null) ? `id:${game.id}` : `pos:${gamesById.size}`;
            if (!gamesById.has(key)) gamesById.set(key, game);
        }
    }

    // The route answers the deduplicated UNION, so a game between two rostered
    // teams comes back once. Map it to BOTH rostered sides, which is what the
    // per-team route returned for each of them.
    for (const game of gamesById.values()) {
        for (const side of [game.homeId, game.awayId]) {
            const key = String(side);
            if (byTeam.has(key)) byTeam.get(key).push(game);
        }
    }
    return byTeam;
}

// Fetches the resolved scoring config (model + values) for a league via the
// API, so it works in the web process and in job processes alike. Falls back
// to that league's defaults on any error.
// getScoringConfig through the shared TTL cache. Separate from getScoringConfig
// itself so every other caller keeps reading straight through — push-notify and
// updateScores each read it once per pass already.
async function cachedScoringConfig(league) {
    const key = `cfg|${league}`;
    if (_sharedConfigCache.has(key)) return _sharedConfigCache.get(key);
    const cfg = await getScoringConfig(league);
    _sharedConfigCache.set(key, cfg);
    return cfg;
}

async function getScoringConfig(league) {
    var res, data;
    try {
        res = await internalFetch(`${process.env.URL}/scoring-config/${league}`, {
            method: 'GET', headers: { 'Accept': 'application/json' }
        });
        data = await res.json();
    } catch (err) {
        throw new Error(`Could not load scoring config for ${league}: ${err.message}`);
    }

    // A config that didn't load is NOT a config of defaults.
    //
    // This used to swallow every failure and return resolveConfig(league, null).
    // That looks harmless — the route already resolves defaults for a league with
    // no saved doc — but the fallback carries an EMPTY engagementBySeason, so the
    // captain bonus silently became 0 for the whole run, and any commissioner
    // point values, combine mode or rule toggles were ignored while the rules page
    // kept showing them. Silently, at log level nothing. And updateScores caches
    // per league per run, so one bad fetch poisoned every manager in it.
    //
    // Scoring on a guess is worse than not scoring: the pass is idempotent and
    // retried within the hour, whereas a wrong week is banked until someone
    // notices. So this throws, the job records a JobRun error, and the failure
    // email fires.
    if (res.status != 200 || !data || !data.values) {
        throw new Error(`Could not load scoring config for ${league}: HTTP ${res.status}`
            + ((data && data.message) ? ` — ${data.message}` : ''));
    }

    // Forward the FULL config — model, values, combineMode, disabled AND
    // enabled — so the scoring jobs honor every structural change a
    // commissioner makes (combine mode, disabled postseason events, opted-in
    // finer win categories), not just point values. Dropping any of these
    // here would make computed scores silently ignore structural config while
    // the rules page still showed it.
    return resolveConfig(league, overridesFromDoc(data));
}

// The rankings a game should be scored against, from the internal /rankings
// endpoint (a Mongo read).
//
// Regular season: that week's poll — the ranking a team held at kickoff.
//
// Postseason: the LATEST regular-season poll, i.e. the last one published before
// the bowls. That is where CFBD puts the selection-day Playoff Committee
// Rankings, and findPoll already prefers those over AP, so a bowl game is scored
// against the actual bracket seeding. This used to read `{season}/1/regular` —
// week 1 of the regular season, which is the AUGUST PRESEASON POLL, published
// before a game had been played. Inert so far, because no postseason rule reads a
// rank and every rank-reading rule is gated to isRegular; but it is the wrong
// poll, and the first rank-sensitive postseason rule anyone adds would have
// silently scored off it.
//
// The same (season, week, seasonType) doc is needed by every game in a week and
// by both league models, so callers that score many games in one run
// (updateScores / calculateTeamScores) pass a `cache` Map to reuse it instead of
// re-reading it per game. Without a cache it always fetches — so direct callers
// stay stateless and correct even if rankings change.
async function getRankingsForGame(game, week, season, cache) {
    var isPost = game.seasonType == "postseason";
    var lookupWeek = isPost ? 'latest' : week;
    var lookupType = isPost ? 'regular' : game.seasonType;

    var key = `${season}|${lookupWeek}|${lookupType}`;
    if (cache && cache.has(key)) return cache.get(key);

    var response = await internalFetch(`${process.env.URL}/rankings/${season}/${lookupWeek}/${lookupType}`, {
        method: 'GET',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }
    });
    var data = await response.json();
    if (cache) cache.set(key, data);
    return data;
}

// The CFP bracket facts for ONE game, or null when there's no bracket evidence
// for it — which the detectors read as "fall back to the notes strings".
//
// Shares the `cache` Map with the rankings above (distinct key prefix): the
// season's whole bracket is one document, so a run that scores many games reads
// it once. Regular-season games skip the read entirely — the bracket is
// postseason by definition.
//
// Degrades to null on ANY failure, including a 404 for a season with no bracket
// on file. A missing bracket must never break scoring: the notes path still
// produces the same score it always did.
async function getBracketForGame(game, season, cache) {
    if (!game || game.seasonType != "postseason") return null;

    var key = `bracket|${season}`;
    var bracket = null;
    if (cache && cache.has(key)) {
        bracket = cache.get(key);
    } else {
        try {
            var response = await internalFetch(`${process.env.URL}/playoffs/cfp/${season}`, {
                method: 'GET',
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' }
            });
            if (response.status == 200) bracket = await response.json();
        } catch (e) {
            console.log(`CFP bracket unavailable for ${season}, scoring from game notes:`, e.message);
        }
        if (cache) cache.set(key, bracket);
    }
    return factsForGame(bracket, game.id);
}

// --- unified scoring engine ---------------------------------------------

// Coerces the `cfg` arg accepted by calculateScoreV1/V2 into the shape the
// engine needs: { combineMode, values, disabled }. A fully-resolved config
// (from resolveConfig / getScoringConfig) is passed through; a bare point-values
// object is wrapped, letting the model's default combine mode apply and leaving
// all postseason events enabled.
function normalizeCfg(model, cfg) {
    if (cfg && typeof cfg === 'object' && cfg.values && typeof cfg.values === 'object') {
        // Whitelist: every field the engine reads must be listed here or it is
        // silently dropped between a resolved config and evaluate().
        return {
            combineMode: cfg.combineMode, values: cfg.values,
            disabled: cfg.disabled || [], enabled: cfg.enabled || [],
            powerConferences: cfg.powerConferences
        };
    }
    return { combineMode: undefined, values: cfg || {}, disabled: [], enabled: [] };
}

function pointsOf(values, key) {
    var v = values[key];
    return typeof v === 'number' ? v : 0;
}

// A rule's points, scaled when the rule says so.
//
// `scaleBy` names a NUMBER on the context to multiply by — only the
// basketball seed-upset bonus uses it, where the points are "per seed" and a
// 12 beating a 5 is worth seven times the configured value. Every other rule
// in the app has a fixed value, and a missing or non-numeric scale yields 0
// rather than the unscaled points, so a rule that asked to be scaled never
// silently pays out flat.
function ruleValue(values, rule, ctx) {
    var base = pointsOf(values, rule.pointsKey);
    if (!rule.scaleBy) return base;
    var by = Number(ctx && ctx[rule.scaleBy]);
    return Number.isFinite(by) ? base * by : 0;
}

// The single data-driven engine both leagues run through. `model` selects the
// code-owned structure (rule lists + default combine mode); `cfg` supplies the
// commissioner's point values, combine-mode override, and disabled postseason
// events. See modules/scoring-defaults.js for the structure and the exact
// precedence rationale.
//
// `bracket` is optional: the game's CFP bracket facts when a bracket is on file.
// Callers that score synthesized or historical games omit it and the postseason
// detectors read the game's notes exactly as before.
function evaluate(model, team, game, rankings, cfg, bracket) {
    var structure = (MODELS[model] || MODELS.claunts).structure;
    var values = cfg.values || {};
    var disabled = cfg.disabled || [];
    var enabled = cfg.enabled || [];
    var combineMode = (cfg.combineMode === 'sum' || cfg.combineMode === 'first')
        ? cfg.combineMode : structure.combineMode;
    // Basketball brings its own context and its own condition vocabulary; the
    // WALK below is shared and untouched. For hoops, `rankings` is a plain
    // {teamId: rank} map as of this game — see modules/hoops-detectors.js.
    var isHoops = model === 'hoops';
    var conditions = isHoops ? HOOPS_CONDITIONS : CONDITIONS;
    var ctx = isHoops
        ? buildHoopsContext(team, game, rankings)
        : buildContext(team, game, rankings, bracket, cfg.powerConferences);

    // 1. Postseason events, in order. Each ON matching rule adds its points; a
    //    non-additive match stops evaluation. This first-match-stop reproduces
    //    the old elif precedence (bracket rounds short-circuit the bowl/regular
    //    paths, so a CFP game at a bowl venue never double-counts).
    var score = 0;
    var matchedPost = false;
    for (var i = 0; i < structure.postseason.length; i++) {
        var pr = structure.postseason[i];
        if (!ruleEnabled(pr, disabled, enabled)) continue;
        var pd = conditions[pr.condition];
        if (pd && pd(ctx)) {
            score += ruleValue(values, pr, ctx);
            matchedPost = true;
            if (!pr.additive) break;
        }
    }
    if (matchedPost) return score;

    // 2. Regular-win group (only if no postseason event matched). Off rules
    //    (a disabled default-on, or a not-opted-in default-off category) are
    //    skipped. Combine mode 'sum' adds every matching rule (Graham); 'first'
    //    takes the first match in priority order (Claunts).
    for (var j = 0; j < structure.regularWin.length; j++) {
        var rr = structure.regularWin[j];
        if (!ruleEnabled(rr, disabled, enabled)) continue;
        var rd = conditions[rr.condition];
        if (rd && rd(ctx)) {
            score += ruleValue(values, rr, ctx);
            if (combineMode !== 'sum') break;
        }
    }
    return score;
}

// Exported for the draft-grade projection (modules/draft-projection.js), which
// reuses the EXACT engine on synthesized games + a locally-supplied rankings
// object — so it never triggers the network rankings fetch that
// calculateScoreV1/V2 do, and stays byte-for-byte consistent with live scoring.
module.exports.evaluate = evaluate;
module.exports.normalizeCfg = normalizeCfg;

// One signature winning game per model, used to build a plain-language "worked
// example" of the two combine modes for the admin UI. Only the WHICH-rules-fire
// mapping is authored here; the points come from the league's live values, so
// the example stays correct as a commissioner edits them.
var EXAMPLE_SCENARIOS = {
    // Non-conference win over a top-10 team → matches the ranked-win rule and
    // the base-win rule.
    claunts: { label: 'a non-conference win over a top-10 team',
        ctx: { isConference: false, rankVal: 2, isPowerFiveUpset: false } },
    // Conference win over a top-10 team → stacks base + conference + top-10 win.
    graham: { label: 'a conference win over a top-10 team',
        ctx: { isConference: true, rankVal: 2, isPowerFiveUpset: false } },
    // Basketball's signature result: the quadrant IS the scenario, and a
    // road win over a top-30 team is the one worth describing.
    hoops: { label: 'a road win over a top-30 team',
        ctx: { quadrant: 1, venue: 'away', isConference: false } }
};

// Runs the model's signature win through the REAL condition detectors and
// reports which regular-win rules it matches, in the model's priority order.
// Off rules (a disabled default-on, or a not-opted-in default-off category) are
// skipped so the example matches how the win actually scores. Each match carries
// its point `key` so the admin can recompute the example live from the
// (possibly-unsaved) input values; `points` is the saved-value fallback. The
// client derives the per-mode totals ('first' = only the first match; 'sum' =
// every match added).
function explainRegularWin(model, values, disabled, enabled) {
    var structure = (MODELS[model] || MODELS.claunts).structure;
    // Basketball has its own scenario AND its own conditions. Without the
    // branch, GET /scoring-config/:league told a basketball commissioner
    // their worked example was "a non-conference win over a top-10 team"
    // and that it scored nothing — a football scenario run through
    // football detectors against a context the hoops rules cannot read.
    var isHoops = model === 'hoops';
    var conditions = isHoops ? HOOPS_CONDITIONS : CONDITIONS;
    var scn = EXAMPLE_SCENARIOS[model] || EXAMPLE_SCENARIOS.claunts;
    var ctx = Object.assign({
        game: { seasonType: 'regular', notes: '' },
        team: 'example', isRegular: true, won: true, played: true, opponent: 'Opponent'
    }, scn.ctx);
    var matched = [];
    for (var i = 0; i < structure.regularWin.length; i++) {
        var rr = structure.regularWin[i];
        if (!ruleEnabled(rr, disabled || [], enabled || [])) continue;
        var det = conditions[rr.condition];
        if (det && det(ctx)) {
            matched.push({ key: rr.pointsKey, label: rr.label, points: pointsOf(values, rr.pointsKey) });
        }
    }
    return { scenario: scn.label, matched: matched };
}
module.exports.explainRegularWin = explainRegularWin;

// Like evaluate(), but for a REAL game: returns the rule(s) that fired (label +
// points) plus the total, instead of a bare number. Mirrors evaluate()'s order
// and skip logic exactly, so `total` equals evaluate()'s score for the same
// inputs (locked by a parity test). Powers the member-facing "why did this game
// score this?" breakdown.
function explainGame(model, team, game, rankings, cfg, bracket) {
    var structure = (MODELS[model] || MODELS.claunts).structure;
    var values = cfg.values || {};
    var disabled = cfg.disabled || [];
    var enabled = cfg.enabled || [];
    var combineMode = (cfg.combineMode === 'sum' || cfg.combineMode === 'first')
        ? cfg.combineMode : structure.combineMode;
    // The same branch evaluate() takes, or the parity this function's own
    // comment promises is not true for basketball: it returned a total of
    // 0 for a game evaluate() scored 61.
    var isHoops = model === 'hoops';
    var conditions = isHoops ? HOOPS_CONDITIONS : CONDITIONS;
    var ctx = isHoops
        ? buildHoopsContext(team, game, rankings)
        : buildContext(team, game, rankings, bracket, cfg.powerConferences);
    var matched = [];
    var add = function (r, group) {
        matched.push({ key: r.pointsKey, label: r.label, points: ruleValue(values, r, ctx), group: group });
    };

    var matchedPost = false;
    for (var i = 0; i < structure.postseason.length; i++) {
        var pr = structure.postseason[i];
        if (!ruleEnabled(pr, disabled, enabled)) continue;
        var pd = conditions[pr.condition];
        if (pd && pd(ctx)) { add(pr, 'postseason'); matchedPost = true; if (!pr.additive) break; }
    }
    if (!matchedPost) {
        for (var j = 0; j < structure.regularWin.length; j++) {
            var rr = structure.regularWin[j];
            if (!ruleEnabled(rr, disabled, enabled)) continue;
            var rd = conditions[rr.condition];
            if (rd && rd(ctx)) { add(rr, 'regular'); if (combineMode !== 'sum') break; }
        }
    }
    return { matched: matched, total: matched.reduce(function (s, m) { return s + m.points; }, 0) };
}
module.exports.explainGame = explainGame;
// Exposed so the per-game breakdown route can reuse the EXACT scoring inputs
// (resolved config + the game's week rankings) the scoring jobs use.
module.exports.getScoringConfig = getScoringConfig;
module.exports.cachedScoringConfig = cachedScoringConfig;
// Drop the cached configs immediately, so an admin who edits a config and then
// rescores does not score against the copy from up to a TTL ago. Called by the
// scoring-config write routes.
module.exports.invalidateScoringConfigCache = function () { _sharedConfigCache.clear(); };
// Test seam: let a spec prove the sharing without waiting out a TTL.
module.exports._clearScoringCaches = function () {
    _sharedRankingCache.clear();
    _sharedConfigCache.clear();
};
module.exports.getRankingsForGame = getRankingsForGame;
module.exports.getBracketForGame = getBracketForGame;

// Exposed for tests: the prior-season config freeze and its per-season latch.
// The latch is the interesting part — it used to be a bare boolean cleared only
// by a process restart, and since #312 a season rollover no longer restarts
// anything.
module.exports.freezePriorSeasonConfig = freezePriorSeasonConfig;
module.exports._resetFreezeLatch = () => { _frozenFor = null; _freezeInFlight.clear(); _freezeFailedAt.clear(); };
