// The Christmas window (modules/holiday.js): on from the day after
// Thanksgiving through Jan 1, off from Jan 2 at midnight CENTRAL. The edges
// are tested in UTC instants on purpose — late on Jan 1 in Chicago is already
// Jan 2 in UTC, and that evening is exactly when a UTC-clock bug would switch
// the snow off six hours early.

const ejs = require('ejs');
const fs = require('fs');
const path = require('path');
const { isHolidaySeason, dayAfterThanksgiving } = require('../modules/holiday');

describe('isHolidaySeason', () => {
    test.each([
        // 2026: Thanksgiving Thu Nov 26 → on from Fri Nov 27 (CST = UTC−6).
        ['2026-11-26T18:00:00Z', false, 'Thanksgiving Day itself: still off'],
        ['2026-11-27T05:59:00Z', false, 'Nov 26, 23:59 CT: still off'],
        ['2026-11-27T06:00:00Z', true,  'Black Friday, 00:00 CT: first minute on'],
        ['2026-11-30T12:00:00Z', true,  'end of November'],
        ['2026-12-01T12:00:00Z', true,  'Dec 1'],
        ['2026-12-25T18:00:00Z', true,  'Christmas Day'],
        ['2027-01-01T12:00:00Z', true,  'New Year\'s Day'],
        ['2027-01-02T05:59:00Z', true,  'Jan 1, 23:59 CT (already Jan 2 in UTC): still on'],
        ['2027-01-02T06:00:00Z', false, 'Jan 2, 00:00 CT: off'],
        ['2027-01-15T12:00:00Z', false, 'mid January'],
        ['2027-07-04T12:00:00Z', false, 'summer'],
        ['2027-11-01T12:00:00Z', false, 'Nov 1'],
        // 2027: Thanksgiving Thu Nov 25 → the start moves a day earlier.
        ['2027-11-25T18:00:00Z', false, '2027 Thanksgiving Day: off'],
        ['2027-11-26T12:00:00Z', true,  '2027 Black Friday: on'],
    ])('%s → %s (%s)', (iso, expected) => {
        expect(isHolidaySeason(new Date(iso))).toBe(expected);
    });

    // Fourth Thursday + 1, across the full Nov 23–29 range it can land in.
    test.each([
        [2026, 27], [2027, 26], [2028, 24], [2029, 23], [2030, 29], [2031, 28],
    ])('Black Friday %i is Nov %i', (year, day) => {
        expect(dayAfterThanksgiving(year)).toBe(day);
    });

    test('defaults to the current time', () => {
        expect(typeof isHolidaySeason()).toBe('boolean');
    });
});

describe('the navbar only ships the holiday pieces while it is on', () => {
    const NAVBAR = path.join(__dirname, '..', 'views', 'partials', 'navbar.ejs');
    const template = fs.readFileSync(NAVBAR, 'utf8');
    const render = (holiday) => ejs.render(template, {
        user: { userId: 'u1', firstName: 'Garrett', role: 'Member' }, holiday
    }, { filename: NAVBAR });

    test('on: hat in the wordmark, snow script and styles loaded', () => {
        const html = render(true);
        expect(html).toMatch(/<div class="brand-title">[\s\S]*class="brand-hat"[\s\S]*<\/div>\s*<\/a>/);
        expect(html).toContain('src="/holiday.js"');
        expect(html).toContain('href="/holiday.css"');
    });

    test.each([false, undefined])('off (%s): none of it', (holiday) => {
        const html = render(holiday);
        expect(html).not.toContain('brand-hat');
        expect(html).not.toContain('/holiday.js');
        expect(html).not.toContain('/holiday.css');
    });
});
