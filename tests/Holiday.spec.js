// The Christmas window (modules/holiday.js): on Dec 15 – Jan 1, off from
// Jan 2 at midnight CENTRAL. The edges are tested in UTC instants on purpose —
// late on Jan 1 in Chicago is already Jan 2 in UTC, and that evening is exactly
// when a UTC-clock bug would switch the snow off six hours early.

const ejs = require('ejs');
const fs = require('fs');
const path = require('path');
const { isHolidaySeason } = require('../modules/holiday');

describe('isHolidaySeason', () => {
    test.each([
        ['2026-12-15T06:00:00Z', true,  'Dec 15, 00:00 CT: first minute on'],
        ['2026-12-15T05:59:00Z', false, 'Dec 14, 23:59 CT: still off'],
        ['2026-12-25T18:00:00Z', true,  'Christmas Day'],
        ['2027-01-01T12:00:00Z', true,  'New Year\'s Day'],
        ['2027-01-02T05:59:00Z', true,  'Jan 1, 23:59 CT (already Jan 2 in UTC): still on'],
        ['2027-01-02T06:00:00Z', false, 'Jan 2, 00:00 CT: off'],
        ['2027-01-15T12:00:00Z', false, 'mid January'],
        ['2027-07-04T12:00:00Z', false, 'summer'],
        ['2027-12-01T12:00:00Z', false, 'Dec 1, before the window'],
        ['2027-12-20T12:00:00Z', true,  'recurs the next year'],
    ])('%s → %s (%s)', (iso, expected) => {
        expect(isHolidaySeason(new Date(iso))).toBe(expected);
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
