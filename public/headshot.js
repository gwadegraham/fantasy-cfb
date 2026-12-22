// Player headshots (client + server; UMD like logo.js). Every player photo in
// the app goes through here, so if ESPN ever stops serving hotlinked images,
// the fix is this one file (point url() at a cached proxy route).
//
// ---- the CDN (measured 17 Dec 2026) ----
//
// ESPN serves a cut-out portrait (600x436 PNG, transparent background, ~200 KB)
// for an athlete id, no key, CORS *. The combiner path resizes it server-side
// (96x70 is ~9 KB), so a list never downloads the full image.
//
// The id is ESPN's athlete id. Football: CFBD's player id IS that id. Basket-
// ball: CBBD's athleteId is NOT — use the roster's `sourceId`.
//
// An id with no photo is a 404, never a placeholder, so img() swaps in ESPN's
// own no-photo silhouette (same 600x436 frame) as a CSS mask filled in shadow
// — Graham's pick over initials and every hand-drawn icon (17 Dec 2026). The
// colour lives in styles.css (.cc-hs-none), so it can follow the surface.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.ccHeadshot = factory();
}(typeof self !== 'undefined' ? self : this, function () {
    var BASE = 'https://a.espncdn.com';
    var SPORTS = { football: 'college-football', basketball: 'mens-college-basketball' };
    var NOPHOTO = BASE + '/i/headshots/nophoto.png';

    // A usable ESPN athlete id: a plain positive integer (string or number).
    // Anything else gets no URL, so nothing requests a guaranteed 404.
    function validId(id) {
        var s = id == null ? '' : String(id).trim();
        return /^[1-9]\d*$/.test(s) ? s : '';
    }

    // The photo URL, or '' for an unknown sport or a bad id. With opts.w and
    // opts.h, the resized (cropped) version.
    function url(sport, espnId, opts) {
        var path = SPORTS[sport], id = validId(espnId);
        if (!path || !id) return '';
        var img = '/i/headshots/' + path + '/players/full/' + id + '.png';
        var w = opts && Number(opts.w), h = opts && Number(opts.h);
        if (w > 0 && h > 0) return BASE + '/combiner/i?img=' + img + '&w=' + Math.round(w) + '&h=' + Math.round(h) + '&scale=crop';
        return BASE + img;
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // The silhouette: a span, so the page's class still sizes it.
    function none(cls) {
        return '<span class="' + esc(((cls || '') + ' cc-hs-none').trim()) + '" aria-hidden="true"></span>';
    }

    // Markup for one headshot: an <img> that turns into the silhouette if ESPN
    // has no photo, or the silhouette straight away when there is no id.
    // opts: { w, h, cls, alt }. alt defaults to '' — the name is always beside
    // a headshot, so a screen reader would only hear it twice.
    function img(sport, espnId, opts) {
        var o = opts || {};
        var src = url(sport, espnId, o);
        if (!src) return none(o.cls);
        return '<img class="' + esc(o.cls || '') + '" src="' + esc(src) + '" alt="' + esc(o.alt || '')
            + '" loading="lazy" onerror="ccHeadshot.miss(this)">';
    }

    // The <img onerror> hook: swap the broken image for the silhouette.
    function miss(el) {
        if (!el || !el.parentNode || typeof document === 'undefined') return;
        var span = document.createElement('span');
        span.className = ((el.className || '') + ' cc-hs-none').trim();
        span.setAttribute('aria-hidden', 'true');
        el.parentNode.replaceChild(span, el);
    }

    return { url: url, img: img, miss: miss, none: none, validId: validId, NOPHOTO: NOPHOTO };
}));
