const mongoose = require('mongoose');

const gameSchema = new mongoose.Schema({
    id: {
        type: Number,
        required: true
    },
    season: {
        type: Number,
        required: true
    },
    week: {
        type: Number,
        required: true
    },
    seasonType: {
        type: String,
        required: true
    },
    startDate: {
        type: String,
        required: true
    },
    startTimeTbd: {
        type: Boolean,
        required: true
    },
    completed: {
        type: Boolean,
    },
    neutralSite: {
        type: Boolean,
        required: true
    },
    conferenceGame: {
        type: Boolean,
        required: true
    },
    attendance: {
        type: Number,
    },
    venueId: {
        type: Number
    },
    venue: {
        type: String
    },
    homeId: {
        type: Number,
        required: true
    },
    homeTeam: {
        type: String,
        required: true
    },
    homeConference: {
        type: String
    },
    homeDivision: {
        type: String,
    },
    homePoints: {
        type: Number
    },
    homeLineScores: {
        type: [Number]
    },
    homePostWinProb: {
        type: String,
    },
    homePregameElo: {
        type: Number,
    },
    homePostgameElo: {
        type: Number,
    },
    awayId: {
        type: Number,
        required: true
    },
    awayTeam: {
        type: String,
        required: true
    },
    awayConference: {
        type: String
    },
    awayDivision: {
        type: String,
    },
    awayPoints: {
        type: Number
    },
    awayLineScores: {
        type: [Number]
    },
    awayPostWinProb: {
        type: String,
    },
    awayPregameElo: {
        type: Number,
    },
    awayPostgameElo: {
        type: Number,
    },
    excitementIndex: {
        type: String,
    },
    highlights: {
        type: String,
    },
    notes: {
        type: String,
    },
    // CFBD pregame win probability for the home team (0–1), fetched weekly from
    // /metrics/wp/pregame. The projection engine reads this directly instead of
    // computing win prob from SP+ margins. Away prob = 1 − pregameWinProb.
    pregameWinProb: {
        type: Number
    },
    // Live in-game win probability for the home team (0–1), updated every
    // poller tick from the CFBD /scoreboard endpoint. Cleared when completed.
    liveHomeWinProb: {
        type: Number
    },
    // Time series of live win probability, one entry per poller tick while the
    // game is in progress. This is the ONLY way to get an in-game WP curve:
    // CFBD's /metrics/wp returns the full per-play series but only AFTER a game
    // is final (it answers with zero points mid-game), and /scoreboard sends
    // winProbability only WHILE a game is in progress — null before and after.
    // So the curve has to be accumulated as it happens; it cannot be backfilled.
    //
    // Resolution is the poll cadence (2 min), not per-play, so fast swings that
    // start and reverse between ticks leave no trace. Unlike the live fields
    // above, these are NOT cleared on completion — the series is the archive.
    // Anchor the front of the chart with pregameWinProb; the last entry is the
    // terminal 1/0 written from the final score on the completion tick.
    wpSnapshots: {
        type: [new mongoose.Schema({
            at:          Date,   // wall clock, for ordering and gap detection
            period:      Number,
            clock:       String, // game clock — the x-axis worth plotting against
            homeWinProb: Number, // 0–1, home perspective (away = 1 − this)
            homePoints:  Number,
            awayPoints:  Number,
            situation:   String,
            lastPlay:    String
        }, { _id: false })],
        default: undefined
    },
    // Live game state from the CFBD /scoreboard endpoint, updated every poller
    // tick while the game is in progress. Frozen once `completed` flips true.
    period: {
        type: Number
    },
    clock: {
        type: String
    },
    possession: {
        type: String
    },
    status: {
        type: String
    },
    // Down-and-distance ("3rd & 7 at LSU 32") and the description of the most
    // recent play, both straight from /scoreboard — no extra CFBD call, they
    // ride along in the same response the poller already pays for.
    //
    // CLEARED when the game completes, the same as liveHomeWinProb. CFBD leaves
    // lastPlay set to "End of 4th quarter." on a finished game, which is noise
    // on a final card; nulling both means "these are populated" is a clean
    // signal that a game is genuinely in progress.
    situation: {
        type: String
    },
    lastPlay: {
        type: String
    },
    // Broadcast info from CFBD /games/media (e.g. outlet "ABC", mediaType "tv").
    mediaType: {
        type: String
    },
    outlet: {
        type: String
    },
    // Post-game team box scores from CFBD /games/teams, keyed by side ('home'/'away').
    // Each value holds the stat categories for that team (e.g. passingYards, rushingYards).
    teamStats: {
        type: Map,
        of: new mongoose.Schema({
            totalYards:         Number,
            netPassingYards:    Number,
            rushingYards:       Number,
            passingTDs:         Number,
            rushingTDs:         Number,
            turnovers:          Number,
            fumblesLost:        Number,
            interceptions:      Number,
            sacks:              Number,
            tacklesForLoss:     Number,
            penalties:          Number,
            thirdDownPct:       Number,
            fourthDownPct:      Number,
            totalPenaltiesYards:Number,
            possessionSeconds:  Number,
            pointsAllowed:      Number,
        }, { _id: false })
    },
    // Per-player box scores from CFBD /games/players, keyed by side ('home'/'away').
    // Each side holds arrays of top performers per stat category.
    playerStats: {
        type: Map,
        of: new mongoose.Schema({
            passing: [new mongoose.Schema({
                name: String, id: String, c: Number, att: Number, yds: Number,
                td: Number, int: Number, qbr: Number
            }, { _id: false })],
            rushing: [new mongoose.Schema({
                name: String, id: String, car: Number, yds: Number,
                td: Number, lng: Number
            }, { _id: false })],
            receiving: [new mongoose.Schema({
                name: String, id: String, rec: Number, yds: Number,
                td: Number, lng: Number
            }, { _id: false })],
            defensive: [new mongoose.Schema({
                name: String, id: String, tot: Number, solo: Number,
                tfl: Number, sacks: Number, int: Number
            }, { _id: false })],
            kicking: [new mongoose.Schema({
                name: String, id: String, fgm: Number, fga: Number,
                pct: Number, lng: Number, xpm: Number, xpa: Number, pts: Number
            }, { _id: false })],
            punting: [new mongoose.Schema({
                name: String, id: String, no: Number, yds: Number,
                avg: Number, lng: Number, tb: Number, in20: Number
            }, { _id: false })],
        }, { _id: false })
    },
    weather: {
        temp:      Number,
        wind:      Number,
        condition: String,
        emoji:     String
    },
    // Drive chart + advanced box score from CFBD /live/plays, written ONCE when
    // a completed game is first viewed (see modules/live-plays.js).
    //
    // That endpoint is billable and its payload is terminal on a final, so
    // persisting it here is what makes a finished game cost zero calls to look
    // at ever again. Its presence is the cache key: a game doc that has this
    // never asks CFBD for plays.
    //
    // Trimmed, not raw: ~50KB per game against 79KB, by dropping each play's
    // wallClock, playTypeId and per-play advanced fields. The plays themselves
    // ARE kept — the play-by-play view reads them, and a game stored without
    // them would show an empty log forever, since a stored summary
    // short-circuits every later fetch.
    livePlays: new mongoose.Schema({
        fetchedAt: Date,
        teams: [new mongoose.Schema({
            teamId: Number, team: String, homeAway: String, lineScores: [Number],
            points: Number, drives: Number, plays: Number,
            scoringOpportunities: Number, pointsPerOpportunity: Number,
            averageStartYardLine: Number,
            lineYards: Number, lineYardsPerRush: Number,
            secondLevelYards: Number, secondLevelYardsPerRush: Number,
            openFieldYards: Number, openFieldYardsPerRush: Number,
            totalEpa: Number, epaPerPlay: Number,
            passingEpa: Number, epaPerPass: Number,
            rushingEpa: Number, epaPerRush: Number,
            successRate: Number, standardDownSuccessRate: Number,
            passingDownSuccessRate: Number,
            explosiveness: Number, deserveToWin: Number
        }, { _id: false })],
        drives: [new mongoose.Schema({
            id: String,
            offense: String, offenseId: Number,
            defense: String, defenseId: Number,
            playCount: Number, yards: Number,
            startPeriod: Number, startClock: String, startYardsToGoal: Number,
            endPeriod: Number, endClock: String, endYardsToGoal: Number,
            duration: String, scoringOpportunity: Boolean,
            result: String, pointsGained: Number,
            // homeScore/awayScore are the score AFTER the play, which is how
            // modules/play-by-play.js identifies a scoring play.
            plays: [new mongoose.Schema({
                period: Number, clock: String,
                teamId: Number, team: String,
                down: Number, distance: Number,
                yardsToGoal: Number, yardsGained: Number,
                playType: String, playText: String,
                homeScore: Number, awayScore: Number
            }, { _id: false })]
        }, { _id: false })]
    }, { _id: false }),
    lastUpdated: {
        type: String
    },
});

// CFBD's game id is the identity of a game everywhere in the app, and the ingest
// routes upsert on it. UNIQUE because a duplicate is not a cosmetic problem: the
// week lookups return every match, and a caller that adds a team's points once
// per returned game DOUBLES that team's score for the week. The index is the
// backstop; routes/games.js upserting is the fix.
//
// Note that this index no longer protects scoring. modules/scoring.js moved off
// the per-team route (`GET /games/seasonType/:st/week/:w/team/:id`) onto the
// batched one, and it deduplicates the response by game id itself — which it has
// to, because a game spanning two id chunks legitimately comes back from two
// requests. That dedupe would also mask a genuine duplicate DOCUMENT rather than
// double-counting it. The browser paths that still read a route directly are
// what this index is guarding now.
gameSchema.index({ id: 1 }, { unique: true });

// Indexes for the standings / H2H / highlights lookups, which all filter by
// season + seasonType (+ week), and by home/away team id via $or. Without these
// every season lookup scans the whole Game collection. Non-unique, additive.
gameSchema.index({ season: 1, seasonType: 1, week: 1 });
gameSchema.index({ season: 1, seasonType: 1, homeId: 1 });
gameSchema.index({ season: 1, seasonType: 1, awayId: 1 });

module.exports = mongoose.model('Game', gameSchema);