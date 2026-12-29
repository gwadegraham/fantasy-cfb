// Link handling inside the iOS app (docs/ios-app-handoff.md). Does nothing in a
// browser or the Home Screen version.
//
// The shell hands every target=_blank link to Safari, which doesn't share the
// app's session, so our own pages open there signed out. Those stay in the app
// instead (swipe back returns). Other sites' plain links, such as news stories,
// open in a sheet over the app. Other sites' _blank links are left alone: the
// system can open them in their own app (Zoom, X).
//
// Works in the browser and under Node (module.exports) for tests.

(function (global) {
    // 'stay': open in this web view. 'sheet': in-app browser. null: leave it.
    function linkAction(anchor, origin) {
        if (!anchor || !anchor.getAttribute('href') || anchor.hasAttribute('download')) return null;
        if (!/^https?:$/.test(anchor.protocol)) return null;
        var blank = anchor.getAttribute('target') === '_blank';
        if (anchor.protocol + '//' + anchor.host === origin) return blank ? 'stay' : null;
        return blank ? null : 'sheet';
    }

    function install(win) {
        if (win.navigator.userAgent.indexOf('CampusClashApp') === -1) return;
        win.document.addEventListener('click', function (e) {
            if (e.defaultPrevented) return;
            var anchor = e.target.closest && e.target.closest('a[href]');
            var action = linkAction(anchor, win.location.origin);
            if (!action) return;
            var plugins = win.Capacitor && win.Capacitor.Plugins;
            if (action === 'sheet' && !(plugins && plugins.Browser)) return;
            e.preventDefault();
            if (action === 'stay') win.location.assign(anchor.href);
            else plugins.Browser.open({ url: anchor.href });
        });
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { linkAction: linkAction, install: install };
    } else {
        install(global);
    }
})(this);
