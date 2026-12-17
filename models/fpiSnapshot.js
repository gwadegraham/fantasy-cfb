const mongoose = require('mongoose');

// One team's ESPN FPI as published for one regular-season WEEK of a past
// season. Written once, by modules/football-history-backfill.js, for the
// projection backtests (the 10-year draft-board and constants study, Dec 2026)
// and anything later that wants "what did the market's best public rating say
// going into that week".
//
// Not the same thing as Team.seasons[].fpiRating, which is the ACTIVE season's
// current FPI, overwritten every week. This keeps every week.
//
// THE TRAP: ESPN rewrote many of its old snapshots after the season ended. A
// row whose lastUpdated is AFTER that week's first kickoff carries end-of-season
// knowledge, and a backtest that reads it flatters whatever it tests (2019 and
// 2022-2025 "preseason" FPI are really final ratings). beforeKickoff says which
// rows are honest; read only those for anything predictive.
const fpiSnapshotSchema = new mongoose.Schema({
    season: { type: Number, required: true },
    // ESPN's regular-season week (types/2/weeks/N), the same numbering as CFBD's.
    week: { type: Number, required: true },
    // ESPN's team id, which is also CFBD's (and so Team.id).
    teamId: { type: Number, required: true },

    fpi: { type: Number },
    projectedWins: { type: Number },
    projectedLosses: { type: Number },
    // ESPN's percentages, 0-100, as published.
    probWinConference: { type: Number },
    probMakePlayoff: { type: Number },
    probWinTitle: { type: Number },
    sosRemainingRank: { type: Number },

    // When ESPN last wrote this row, as ESPN reports it.
    lastUpdated: { type: Date },
    // lastUpdated is before the week's first stored kickoff: the row is what
    // was known going into the week. Null when the week has no stored games to
    // compare against.
    beforeKickoff: { type: Boolean, default: null },
    fetchedAt: { type: Date, default: Date.now }
});

fpiSnapshotSchema.index({ season: 1, week: 1, teamId: 1 }, { unique: true });

module.exports = mongoose.model('FpiSnapshot', fpiSnapshotSchema);
