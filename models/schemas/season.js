const mongoose = require('mongoose');

// The season sub-schemas, shared by models/user.js and models/franchise.js.
//
// Extracted for #313, which splits User into Account + Franchise. During the
// transition BOTH models carry a `seasons` array, and the migration verifies
// itself by diffing one against the other — so the two shapes have to be the
// same object, not two definitions that look alike. A field added to one and
// not the other would make the diff lie.
//
// Nothing here changed in the extraction; it is the same schema User has always
// used, moved.

const locationSchema = new mongoose.Schema({
    venue_id: {
        type: Number,
        required: true
    },
    name: {
        type: String,
        required: true
    },
    city: {
        type: String,
        required: true
    },
    state: {
        type: String,
        required: true
    },
    zip: {
        type: String,
        required: true
    },
    country_code: {
        type: String
    },
    timezone: {
        type: String,
    },
    latitude: {
        type: Number,
        required: true
    },
    longitude: {
        type: Number,
        required: true
    },
    elevation: {
        type: String,
    },
    capacity: {
        type: Number,
        required: true
    },
    year_constructed: {
        type: Number,
    },
    grass: {
        type: Boolean,
        required: true
    },
    dome: {
        type: Boolean,
        required: true
    },
});

const weeklyTeamScoreSchema = new mongoose.Schema({
    team: {
        type: String
    },
    teamId: {
        type: Number
    },
    gameId: {
        type: Number
    },
    score: {
        type: Number
    },
    // Basketball only (#502): the quadrant this game was banked at and the
    // opponent rank behind it, AS SCORED. The pages show these rather than
    // recomputing from rank data that can move after the week is banked.
    // null on a postseason game (scored on the ladder, not a quadrant).
    quadrant: {
        type: Number
    },
    oppRank: {
        type: Number
    },
    // Basketball only: a conference-tournament or postseason game, which
    // scores but sits outside the weekly game modes — Captain does not
    // double it, H2H does not count it (modules/hoops-modes.js). Absent on
    // every other row.
    noModes: {
        type: Boolean
    }
});

const weeklyScoreSchema = new mongoose.Schema({
    week: {
        type: Number,
        required: true
    },
    score: {
        type: Number,
        required: true
    },
    scoreByTeam: {
        type: [weeklyTeamScoreSchema]
    },
    season: {
        type: String
    },
    // Weekly-engagement (#230): which team was captained this week and the
    // extra points it contributed (already included in `score`). Absent when
    // the league hasn't opted into Captain.
    captainTeamId: { type: Number },
    captainBonus: { type: Number },
    // Head-to-head result for this week, written by the H2H bonus pass once the
    // week settles. Like captainBonus, `h2hBonus` is ALREADY INCLUDED in `score`
    // — that is what carries it into cumulativeScore and every surface that
    // ranks by it. The pre-bonus total is score - h2hBonus (see
    // modules/h2h.js baseWeekScore), which is what matchups resolve from.
    // Absent when the league hasn't opted into H2H or the week hasn't settled.
    h2hBonus: { type: Number },
    h2hResult: { type: String, enum: ['W', 'L', 'T'] },
    h2hOpponentId: { type: String }
});

const teamSchema = new mongoose.Schema({
    id: {
        type: Number,
        required: true
    },
    school: {
        type: String,
        required: true
    },
    mascot: {
        type: String,
        required: true
    },
    abbreviation: {
        type: String,
        required: true
    },
    alt_name1: {
        type: String
    },
    alt_name2: {
        type: String
    },
    alt_name3: {
        type: String
    },
    alternateNames: {
        type: [String]
    },
    conference: {
        type: String,
        required: true
    },
    division: {
        type: String
    },
    color: {
        type: String,
        required: true
    },
    alt_color: {
        type: String,
    },
    logos: {
        type: [String],
        required: true
    },
    twitter: {
        type: String
    },
    // OPTIONAL, because a basketball team has no football venue (#320).
    //
    // locationSchema requires lat/long, capacity, grass and dome — a stadium
    // shape. A hoopsTeam carries a venue name, city and state and nothing
    // else, so requiring this meant a basketball draft could run to completion
    // and persist ZERO rosters: every PATCH 400s on the missing field.
    //
    // Optional, NOT loosened. Every subfield inside locationSchema is still
    // required, so a location is either absent or complete — a half-filled
    // one would be a football shape asserted about a basketball arena, which
    // is the version of this that is painful to unpick later.
    //
    // This is a step toward not embedding the team at all: a roster entry
    // should be a reference resolved against the per-sport collection, which
    // removes the shared shape, the ~100KB documents and the stale copies
    // together. See the tech-debt issue; nothing here makes that harder.
    location: {
        type: locationSchema
    }
});

const seasonSchema = new mongoose.Schema({
    season: {
        type: Number
    },
    // The manager's custom franchise name for this season (e.g. "Garrett's
    // Gridiron Gang"). Season-scoped so it can change year to year.
    franchiseName: {
        type: String
    },
    draftPosition: {
        type: Number
    },
    // FOOTBALL's roster: a full copy of each team document.
    //
    // Kept as-is deliberately. Every football reader expects these objects,
    // the scoring pass writes them nightly, and converting that mid-season is
    // the job filed as #478 — for an offseason, not for now.
    teams: {
        type: [teamSchema]
    },

    // BASKETBALL's roster: a pointer, resolved against the per-sport team
    // collection for THIS season.
    //
    // Why basketball starts here rather than copying football:
    //
    //   - there is no shared shape to satisfy. teamSchema demands football
    //     facts — a stadium's coordinates, capacity, grass, dome — which an
    //     arena does not have. #477 relaxed `location` so a hoops team could
    //     be stored at all; a reference removes the question instead.
    //   - a copy goes stale. It is frozen at DRAFT time, in October, and the
    //     hoopsTeam model records 27 teams carrying a different conference in
    //     2027 than 2026. A reference resolves to that season's own row.
    //   - basketball's readers do not exist yet. Scoring, My Team and
    //     standings are all still to be written, so they get written against
    //     this and never need converting. Football's dozen callers would.
    //
    // HISTORY STILL WORKS, because the lookup is keyed on season as well as
    // id and the season is this very subdocument's. `hoopsteams` is one row
    // per (season, id) and an ingest upserts on that key, so 2027's ACC row
    // survives 2028 moving that team to the SEC.
    //
    // The cost, recorded honestly: a reference shares fate with the team
    // collection. A copy is an accidental backup — an ingest run against the
    // wrong season (see the warning in models/hoopsTeam.js) would corrupt
    // every historical roster at once here, where copies would survive it.
    //
    // `default: undefined` like `captains` below, and this is not cosmetic:
    // without it mongoose materialises `teamRefs: []` on EVERY football season,
    // in storage and in the PATCH /users/draft/:id response — and a
    // byte-identical response is the contract modules/franchise-repo.js states
    // four times that it preserves. The nightly scoring write would have
    // backfilled the empty array across every franchise.
    teamRefs: {
        type: [new mongoose.Schema({
            id: { type: Number, required: true },
            sport: { type: String, enum: ['football', 'basketball'], required: true }
        }, { _id: false })],
        default: undefined
    },
    cumulativeScore: {
        type: Number
    },
    weeklyScore: {
        type: [weeklyScoreSchema]
    },
    // Optional weekly-engagement layer (#230): the manager's Captain pick per
    // week (teamId doubled in scoring for opted-in leagues). Empty otherwise.
    // `auto: true` marks a basketball DEFAULT frozen at the lock reminder or
    // the lock (modules/hoops-captain.js freezeAutoCaptain) — scored like a
    // pick, shown as a default. Football writes it from 2027 (modules/captain-ev.js).
    captains: {
        type: [{ week: Number, teamId: Number, auto: Boolean }],
        default: undefined
    }
});

module.exports = { locationSchema, weeklyTeamScoreSchema, weeklyScoreSchema, teamSchema, seasonSchema };
