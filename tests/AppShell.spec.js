const { install } = require('../public/app-shell.js');

const ORIGIN = 'https://campusclash.io';

// Just enough of a window and an anchor for the click handler.
function setup({ userAgent = 'iPhone CampusClashApp', browser = true } = {}) {
    const win = {
        navigator: { userAgent },
        location: { origin: ORIGIN, assign: jest.fn() },
        document: { addEventListener: jest.fn() },
        Capacitor: { Plugins: browser ? { Browser: { open: jest.fn() } } : {} }
    };
    install(win);
    return win;
}

function click(win, href, attrs = {}) {
    const url = new URL(href, ORIGIN);
    const all = { href, ...attrs };
    const anchor = {
        href: url.href, protocol: url.protocol, host: url.host,
        getAttribute: (name) => (name in all ? all[name] : null),
        hasAttribute: (name) => name in all
    };
    const event = {
        defaultPrevented: false,
        preventDefault: jest.fn(),
        target: { closest: () => anchor }
    };
    win.document.addEventListener.mock.calls[0][1](event);
    return event;
}

describe('links inside the iOS app', () => {
    it('keeps our own new-tab links in the app', () => {
        const win = setup();
        const event = click(win, '/team?team=194', { target: '_blank' });
        expect(event.preventDefault).toHaveBeenCalled();
        expect(win.location.assign).toHaveBeenCalledWith(ORIGIN + '/team?team=194');
    });

    it('opens another site\'s plain link in the sheet', () => {
        const win = setup();
        click(win, 'https://www.espn.com/story');
        expect(win.Capacitor.Plugins.Browser.open).toHaveBeenCalledWith({ url: 'https://www.espn.com/story' });
    });

    it.each([
        ['our own plain link', '/standings', {}],
        ['another site\'s new-tab link', 'https://zoom.us/j/1', { target: '_blank' }],
        ['a download', '/file.png', { download: 'file.png', target: '_blank' }],
        ['a mail link', 'mailto:someone@example.com', {}]
    ])('leaves %s alone', (_name, href, attrs) => {
        const win = setup();
        expect(click(win, href, attrs).preventDefault).not.toHaveBeenCalled();
    });

    it('leaves another site alone when there is no in-app browser', () => {
        const win = setup({ browser: false });
        expect(click(win, 'https://www.espn.com/story').preventDefault).not.toHaveBeenCalled();
    });

    it('does nothing in a normal browser', () => {
        expect(setup({ userAgent: 'iPhone Safari' }).document.addEventListener).not.toHaveBeenCalled();
    });
});
