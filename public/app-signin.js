// Sign-in inside the iOS app (docs/ios-app-handoff.md, step 4). Runs on the
// page modules/app-auth.js serves to the app's web view only. Auth0 opens in the
// system browser sheet and comes back on the app's URL scheme; the exchange and
// handoff happen HERE, in the web view, because they set its session cookie.
(function () {
    var plugins = window.Capacitor && window.Capacitor.Plugins;
    var button = document.getElementById('signin');
    var status = document.getElementById('status');
    var FAILED = 'Sign-in failed. Try again.';
    var LOGOUT_PREFIX = 'io.campusclash.app://logout';
    var OPENED = 'ccSignInOpened';
    var SPLASH_MS = 1500; // the app's launch animation, which the sheet would cover
    var config = null;
    var attempt = null; // { verifier, state } of the sign-in in progress

    function say(message) {
        status.textContent = message;
    }

    function fail(message) {
        attempt = null;
        button.disabled = false;
        say(message);
    }

    function base64url(bytes) {
        return btoa(String.fromCharCode.apply(null, bytes))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function random() {
        return base64url(crypto.getRandomValues(new Uint8Array(32)));
    }

    async function loadConfig() {
        if (config) return config;
        var response = await fetch('/auth/app/config');
        if (!response.ok) throw new Error('config ' + response.status);
        config = await response.json();
        return config;
    }

    // Closing fails when the sheet is already gone, which is fine.
    function closeSheet() {
        return Promise.resolve(plugins.Browser.close()).catch(function () {});
    }

    async function signIn() {
        button.disabled = true;
        say('');
        try {
            var settings = await loadConfig();
            var verifier = random();
            var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
            attempt = { verifier: verifier, state: random() };
            var query = new URLSearchParams({
                response_type: 'code',
                client_id: settings.clientId,
                redirect_uri: settings.redirectUri,
                scope: settings.scope,
                state: attempt.state,
                code_challenge: base64url(new Uint8Array(digest)),
                code_challenge_method: 'S256'
            });
            await plugins.Browser.open({ url: settings.authorizeUrl + '?' + query });
        } catch (e) {
            fail(FAILED);
        }
    }

    async function returned(event) {
        var url = String((event && event.url) || '');
        if (url.indexOf(LOGOUT_PREFIX) === 0) return closeSheet();

        var current = attempt;
        if (!current || !config || url.indexOf(config.redirectUri) !== 0) return;
        var params = new URLSearchParams(url.split('?')[1] || '');
        // Anything can open the app's scheme; only our own attempt is answered.
        if (params.get('state') !== current.state) return;
        attempt = null;
        closeSheet();

        // Auth0 says why when a login rule refuses someone.
        if (params.get('error')) return fail(params.get('error_description') || FAILED);
        say('Signing in…');
        try {
            var response = await fetch('/auth/app/exchange', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: params.get('code'), codeVerifier: current.verifier })
            });
            var body = await response.json().catch(function () { return {}; });
            if (!response.ok || !body.handoffUrl) return fail(body.message || FAILED);
            // replace, so swiping back never returns to this page.
            window.location.replace(body.handoffUrl);
        } catch (e) {
            fail(FAILED);
        }
    }

    if (!plugins || !plugins.Browser || !plugins.App) {
        button.disabled = true;
        say('Update the app to sign in.');
        return;
    }

    plugins.App.addListener('appUrlOpen', returned);
    // The sheet was closed by hand: let them try again.
    plugins.Browser.addListener('browserFinished', function () {
        button.disabled = false;
    });
    button.addEventListener('click', signIn);

    if (document.body.hasAttribute('data-signed-out')) {
        loadConfig()
            .then(function (settings) { return plugins.Browser.open({ url: settings.logoutUrl }); })
            .catch(function () {});
    } else if (!window.sessionStorage.getItem(OPENED)) {
        // Only once per launch, so a refused sign-in can't reopen it forever.
        window.setTimeout(function () {
            if (button.disabled || attempt) return; // they got there first
            window.sessionStorage.setItem(OPENED, '1');
            signIn();
        }, SPLASH_MS);
    }
})();
