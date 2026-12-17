const mongoose = require('mongoose');

// The CFP's quarterfinal, semifinal and title-game schedule, entered by hand.
//
// CFBD lists those games only once both teams are known, but the bowls, dates,
// kickoffs and TV are announced months earlier. Until CFBD catches up, these
// rows are what the CFP Bracket page and the Scores Postseason tab draw for
// each unfilled slot. Once CFBD lists a slot's real game, the real game wins
// and the row here is ignored (modules/cfp-schedule.js `coveredSlots`).
//
// Its own collection, NOT a field on CfpBracket: a bracket refresh REPLACES
// that doc with a fresh CFBD snapshot (routes/playoffs.js), which would wipe
// anything typed in by hand.
const slotSchema = new mongoose.Schema({
    // QF1..QF4, SF1, SF2, CH — the same slot names fillBracketSlots gives its
    // placeholders (draw order from modules/cfp-draw.js), so the two join on
    // it. The 24-team field (2027+) has the same names; its quarterfinals pair
    // Second Round winners (modules/cfp-schedule.js SLOTS_24).
    slot: {
        type: String,
        required: true
    },
    // As it appears in CFBD's notes once the real game is listed ("Fiesta
    // Bowl", "National Championship"); that is how the real game is spotted.
    bowlName: {
        type: String
    },
    startDate: {
        type: Date
    },
    venue: {
        type: String
    },
    outlet: {
        type: String
    }
}, { _id: false });

const cfpScheduleSchema = new mongoose.Schema({
    season: {
        type: Number,
        required: true,
        unique: true
    },
    slots: {
        type: [slotSchema]
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

module.exports = mongoose.model('CfpSchedule', cfpScheduleSchema);
