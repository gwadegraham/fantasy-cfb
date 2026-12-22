// Christmas dress-up window: snow on every page + a Santa hat on the wordmark.
//
// On from Dec 15 through Jan 1, off from Jan 2 at midnight Central — the same
// clock every scoring job and the weekend hold run on, so "turns off on the
// 2nd" means the 2nd for the league, not for whichever zone the dyno is in.
// Recurs every year; change the two constants to move it.
//
// The server decides, not the browser: the navbar only ships the hat markup
// and the snow script while this is true, so nobody downloads either in July.

const START = { month: 12, day: 15 };   // first day on
const END = { month: 1, day: 1 };       // last day on (the window wraps New Year)

// Built once: this runs on every request, static files included.
const CENTRAL = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', month: 'numeric', day: 'numeric'
});

// Month and day of `now` as seen in Central time.
function centralMonthDay(now) {
    const parts = CENTRAL.formatToParts(now);
    const get = (type) => Number(parts.find(p => p.type === type).value);
    return { month: get('month'), day: get('day') };
}

const onOrAfter = (md, ref) => md.month > ref.month || (md.month === ref.month && md.day >= ref.day);
const onOrBefore = (md, ref) => md.month < ref.month || (md.month === ref.month && md.day <= ref.day);

function isHolidaySeason(now = new Date()) {
    const md = centralMonthDay(now);
    return onOrAfter(md, START) || onOrBefore(md, END);
}

module.exports = { isHolidaySeason };
