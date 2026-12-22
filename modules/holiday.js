// Christmas dress-up window: snow on every page + a Santa hat on the wordmark.
//
// On from the day after Thanksgiving through Jan 1, off from Jan 2 at midnight
// Central — the same clock every scoring job and the weekend hold run on, so
// "turns off on the 2nd" means the 2nd for the league, not for whichever zone
// the dyno is in. Recurs every year.
//
// Thanksgiving is the fourth Thursday of November, so the start moves between
// Nov 23 and Nov 29 from year to year; it is worked out, not hardcoded.
//
// The server decides, not the browser: the navbar only ships the hat markup
// and the snow script while this is true, so nobody downloads either in July.

const END = { month: 1, day: 1 };       // last day on (the window wraps New Year)

// Built once: this runs on every request, static files included.
const CENTRAL = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: 'numeric', day: 'numeric'
});

// Year, month and day of `now` as seen in Central time.
function centralDate(now) {
    const parts = CENTRAL.formatToParts(now);
    const get = (type) => Number(parts.find(p => p.type === type).value);
    return { year: get('year'), month: get('month'), day: get('day') };
}

// Day of November that Black Friday falls on in `year` (Nov 23–29).
function dayAfterThanksgiving(year) {
    const nov1 = new Date(Date.UTC(year, 10, 1)).getUTCDay();   // 0 = Sunday
    const firstThursday = 1 + ((4 - nov1 + 7) % 7);
    return firstThursday + 21 + 1;
}

function isHolidaySeason(now = new Date()) {
    const d = centralDate(now);
    if (d.month === 11) return d.day >= dayAfterThanksgiving(d.year);
    if (d.month === 12) return true;
    return d.month === END.month && d.day <= END.day;
}

module.exports = { isHolidaySeason, dayAfterThanksgiving };
