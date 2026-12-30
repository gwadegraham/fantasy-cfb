// Turns CFBD's `lastPlay` into a few words for a score alert:
//   "(05:39) Shotgun #16 A.Manning pass complete short right to #0 R.Brown
//    caught at MS ST02, for 4 yards to the MS ST00 TOUCHDOWN, clock 05:35"
//   -> "A. Manning 4-yd TD pass to R. Brown"
//
// `lastPlay` is only the last play CFBD had reported when we polled, so it may
// be the extra point, the kickoff or a timeout instead of the score. Anything
// not clearly the scoring play returns null and the alert goes without it: no
// detail is fine, the wrong player is not. DB-free.

// An initial, then capitalised words: a line with a player left blank never reads
// the next words as a name.
const NAME = String.raw`#\d+ ([A-Z]\.[\w.,'’-]+(?: [A-Z][\w.,'’-]*)*)`;
const YARDS = String.raw`(\d+) yards?`;
const TO_END_ZONE = String.raw`to the [^,()]*?00 TOUCHDOWN`;

const PASS = new RegExp(`${NAME} pass complete\\b.*? to ${NAME} (?:caught at [^,]+, )?for ${YARDS} ${TO_END_ZONE}`);
const RUSH = new RegExp(`${NAME} rush\\b[^#]*? for ${YARDS} gain ${TO_END_ZONE}`);
const RETURN = new RegExp(`${NAME} return ${YARDS} ${TO_END_ZONE}`);
const FIELD_GOAL = new RegExp(`${NAME} field goal attempt from ${YARDS} GOOD`);

// How far the play's own clock may sit from the scoreboard's, in seconds.
const MAX_CLOCK_GAP = 60;

// "A.Manning" -> "A. Manning"
const nameOf = raw => raw.trim().replace(/^([A-Z])\.(?=\S)/, '$1. ');

function seconds(clock) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(clock || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// True when the play carries a snap time that does not fit the scoreboard
// clock: an earlier play CFBD has not moved on from.
function isStale(play, clock) {
    const snap = seconds((/^\((\d{1,2}:\d{2})\)/.exec(play) || [])[1]);
    const now = seconds(clock);
    return snap != null && now != null && Math.abs(snap - now) > MAX_CLOCK_GAP;
}

// How a score of `delta` points happened, or null when the text does not say.
function describeScore(play, delta, clock) {
    if (typeof play !== 'string' || /NO PLAY/i.test(play) || isStale(play, clock)) return null;
    let m;
    if (delta === 3) {
        m = FIELD_GOAL.exec(play);
        return m ? `${nameOf(m[1])} ${m[2]}-yd field goal` : null;
    }
    if (delta !== 6 && delta !== 7 && delta !== 8) return null;

    m = RETURN.exec(play);
    if (m) {
        const how = /pass intercepted/.test(play) ? 'interception return'
            : /fumble/.test(play) ? 'fumble return'
            : /field goal attempt/.test(play) ? 'return'
            : /\bpunt\b/.test(play) ? 'punt return'
            : /\bkickoff\b/.test(play) ? 'kickoff return'
            : 'return';
        const yards = Number(m[2]) ? `${m[2]}-yd ` : '';
        return `${nameOf(m[1])} ${yards}${how} TD`;
    }
    // A fumble names the player who lost it first, so only a return is safe.
    if (/fumble|intercepted/.test(play)) return null;
    m = PASS.exec(play);
    if (m) return `${nameOf(m[1])} ${m[3]}-yd TD pass to ${nameOf(m[2])}`;
    m = RUSH.exec(play);
    if (m) return `${nameOf(m[1])} ${m[2]}-yd TD run`;
    return null;
}

// What two points were: 'conversion', 'safety', or null when the text can't say.
function twoPointKind(play) {
    if (typeof play !== 'string') return null;
    if (/two.point|conversion/i.test(play)) return 'conversion';
    if (/\bsafety\b/i.test(play)) return 'safety';
    return null;
}

module.exports = { describeScore, twoPointKind };
