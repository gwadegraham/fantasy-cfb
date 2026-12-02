// The CFP bracket link is for every member of a football league (Dec 2026).
// It was Admin-only while the field was a September projection; the regular-
// season recap now sends everyone there, so a link only Admins see would leave
// that story pointing at a page nobody can find again.
//
// Rendered through ejs against the real views/partials/navbar.ejs rather than
// asserted on a string, so a later refactor of the surrounding markup can't
// quietly drop or re-gate the link while a substring test still passes.

const ejs = require('ejs');
const fs = require('fs');
const path = require('path');

const NAVBAR = path.join(__dirname, '..', 'views', 'partials', 'navbar.ejs');
const template = fs.readFileSync(NAVBAR, 'utf8');

// Only `user` is required; everything else the partial reads is typeof-guarded.
const render = (role) => ejs.render(template, {
    user: { userId: 'u1', firstName: 'Garrett', role: role }
}, { filename: NAVBAR });

const ROLES = ['Admin', 'League Manager', 'Member', ''];

describe('the CFP bracket nav link', () => {
    test.each(ROLES)('is there for role "%s"', (role) => {
        expect(render(role)).toContain('href="/cfp-bracket"');
    });
});

// #518: football and basketball have separate admin pages. An Admin viewing a
// basketball league is linked to its page; a League Manager always manages
// their own football league on /admin.
describe('the admin link follows the sport being viewed', () => {
    const renderAs = (role, viewerSport) => ejs.render(template, {
        user: { userId: 'u1', firstName: 'Garrett', role }, viewerSport
    }, { filename: NAVBAR });

    test('an Admin viewing basketball goes to the basketball admin page', () => {
        expect(renderAs('Admin', 'basketball')).toContain('admin-page href="/hoops/admin"');
    });
    test('an Admin viewing football goes to /admin', () => {
        expect(renderAs('Admin', 'football')).toContain('admin-page href="/admin"');
    });
    test('a League Manager goes to /admin whatever they view', () => {
        const html = renderAs('League Manager', 'basketball');
        expect(html).toContain('admin-page href="/admin"');
        expect(html).not.toContain('/hoops/admin');
    });
});

// #564: the bracket page is football-only, so nobody viewing a basketball
// league is offered it.
describe('the CFP bracket link follows the sport being viewed', () => {
    const renderAs = (role, viewerSport) => ejs.render(template, {
        user: { userId: 'u1', firstName: 'Garrett', role }, viewerSport
    }, { filename: NAVBAR });

    test.each(['Admin', 'Member'])('hidden from %s viewing basketball', (role) => {
        expect(renderAs(role, 'basketball')).not.toContain('/cfp-bracket');
    });
    test.each(['Admin', 'Member'])('there for %s viewing football', (role) => {
        expect(renderAs(role, 'football')).toContain('href="/cfp-bracket"');
    });
});

// #564: a basketball-only manager who installs the app should not be told it
// is a football app.
describe('the PWA manifest', () => {
    const manifest = require('../public/manifest.json');
    test('does not name one sport', () => {
        expect(manifest.description).not.toMatch(/football|basketball/i);
    });
});
