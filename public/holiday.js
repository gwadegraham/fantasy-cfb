// Christmas snow: flakes fall over every page and pile up on top of the cards
// and along the phone tab bar. Loaded by the navbar only while
// modules/holiday.js says it's the season (day after Thanksgiving – Jan 1, Central).
//
// Fresh on every page, starting from a light dusting so a page never loads
// bare; falling snow builds it to full depth over a couple of minutes.
// Deliberately not carried between pages: every page has different cards, so
// saved drift heights would have nowhere to land.
//
// Which elements catch snow is decided by LOOKING, not by a list of class
// names: anything painted in the card colours (--cc-surface / --cc-surface-2)
// that is card-sized and not inside another card. So a new page or tile picks
// it up with no edit here. Cards that render later (My Team's bento is built
// by script) are found by a debounced re-scan on DOM changes.
//
// Decoration only: pointer-events none everywhere, nothing under
// prefers-reduced-motion, and requestAnimationFrame stops by itself in a
// background tab.
(function () {
    'use strict';
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const DPR = Math.min(window.devicePixelRatio || 1, 2);
    const COL = 3;              // px per drift column
    const CARD_MAX = 11;        // drift cap on a card, px — under the 12px gap between My Team tiles
    const BAR_MAX = 16;         // drift cap on the tab bar
    const DUSTING = 0.3;        // share of the cap already there on load
    const FLAKES = 46;
    const MAX_SURFACES = 60;
    const MIN_W = 140, MIN_H = 36;

    const surfaces = [];        // { el, c, ctx, maxH, inset, fixed, h, w, dirty, top, left }
    let coverLine = 0, barTop = Infinity, rects = [];
    let topBars = [];           // sticky/fixed bars at the top of the screen that cards slide under

    // ---------- surfaces ----------
    function addSurface(el, maxH, inset, fixed) {
        const c = document.createElement('canvas');
        c.className = 'cc-snow-pile' + (fixed ? ' fixed' : '');
        c.setAttribute('aria-hidden', 'true');
        document.body.appendChild(c);
        const s = { el, c, ctx: c.getContext('2d'), maxH, inset, fixed, h: null, w: 0, dirty: true, top: null, left: null, fresh: true };
        surfaces.push(s);
        return s;
    }
    function dropSurface(s) {
        s.c.remove();
        surfaces.splice(surfaces.indexOf(s), 1);
    }

    // The drift tapers into each end following the card's rounded corner, so
    // snow never hangs off past the curve into thin air.
    function cap(s, i) {
        const x = i * COL, edge = Math.min(x, s.w - x);
        if (edge < s.inset) return 0;
        const t = Math.min(1, (edge - s.inset) / 22);
        return s.maxH * (0.25 + 0.75 * Math.sqrt(t));
    }

    function size(s, w) {
        if (w === s.w && s.h) return;
        const old = s.h;
        s.w = w;
        const n = Math.ceil(w / COL) + 1;
        s.h = new Float32Array(n);
        if (old) for (let i = 0; i < n; i++) s.h[i] = Math.min(cap(s, i), old[Math.min(old.length - 1, Math.round(i * old.length / n))]);
        if (s.fresh) {
            // The dusting: uneven, so it reads as snow rather than a white rule.
            for (let i = 0; i < n; i++) {
                const noise = 0.78 + 0.22 * Math.sin(i * 0.21 + w) * Math.cos(i * 0.07);
                s.h[i] = Math.min(cap(s, i), s.maxH * DUSTING * noise);
            }
            s.fresh = false;
        }
        const H = s.maxH + 4;
        s.c.width = Math.round(w * DPR);
        s.c.height = Math.round(H * DPR);
        s.c.style.width = w + 'px';
        s.c.style.height = H + 'px';
        s.dirty = true;
    }

    function deposit(s, x, amt) {
        const i = Math.round(x / COL);
        for (let d = -7; d <= 7; d++) {
            const j = i + d;
            if (j < 0 || j >= s.h.length) continue;
            s.h[j] = Math.min(cap(s, j), s.h[j] + amt * Math.exp(-(d * d) / 14) * 0.45);
        }
        // Settle: snow slides off anything steeper than its angle of repose,
        // which is what turns a run of landings into a blanket, not spikes.
        for (let pass = 0; pass < 2; pass++) {
            for (let j = Math.max(1, i - 14); j < Math.min(s.h.length - 1, i + 14); j++) {
                for (const k of [j - 1, j + 1]) {
                    const diff = s.h[j] - s.h[k];
                    if (diff > 0.9) {
                        const m = (diff - 0.9) / 2;
                        s.h[j] -= m;
                        s.h[k] = Math.min(cap(s, k), s.h[k] + m);
                    }
                }
            }
        }
        s.dirty = true;
    }

    function draw(s) {
        if (!s.dirty || !s.h) return;
        s.dirty = false;
        const { ctx, h } = s, H = s.maxH + 4;
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.clearRect(0, 0, s.w, H);
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let i = 0; i < h.length; i++) ctx.lineTo(i * COL, H - h[i]);
        ctx.lineTo(s.w, H);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, H - s.maxH, 0, H);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(1, '#dfe6f7');
        ctx.fillStyle = g;
        ctx.shadowColor = 'rgba(0,0,0,.35)';
        ctx.shadowBlur = 2;
        ctx.shadowOffsetY = 1;
        ctx.fill();
        ctx.shadowColor = 'transparent';
    }

    // ---------- finding the cards ----------
    // The card colours as the browser resolves them, so the comparison below is
    // computed-to-computed and survives any token change in styles.css.
    function resolvedColours() {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden';
        document.body.appendChild(probe);
        const out = ['--cc-surface', '--cc-surface-2'].map(v => {
            probe.style.backgroundColor = `var(${v})`;
            return getComputedStyle(probe).backgroundColor;
        });
        probe.remove();
        return new Set(out.filter(c => c && c !== 'rgba(0, 0, 0, 0)'));
    }

    let CARD_COLOURS = null;
    const SKIP = '#navbar, .tab-bar, [role="dialog"], [aria-modal="true"], .navbar-links, .uh-drawer, .league-sheet';

    // No snow for a card inside a scrolling strip (Hall of Fame champions, the
    // draft board): its drift would float outside the strip, and one off to
    // the side widens the page so the phone can pan sideways. Nor inside
    // anything fixed (popups like the recap and Captain notices): the drift
    // lives in page coordinates and would stay behind when the popup moves.
    function inScroller(el) {
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (cs.position === 'fixed' || /(auto|scroll)/.test(cs.overflowX + cs.overflowY)) return true;
        }
        return false;
    }

    function findCards() {
        const chosen = [];
        const picked = new Set();
        const nodes = document.body.querySelectorAll('div, section, article, aside, button, a, li, details, table, form');
        const bars = [];
        for (const el of nodes) {
            if (el.classList.contains('cc-snow-pile')) continue;
            const cs = getComputedStyle(el);
            // Anything pinned to the top (the navbar, the Scores filter bar)
            // is a ceiling: a card that scrolls under it has to lose its snow.
            if ((cs.position === 'sticky' || cs.position === 'fixed') && !el.closest('.tab-bar')) {
                const r = el.getBoundingClientRect();
                if (r.height > 0 && r.height < innerHeight / 3 && r.width > innerWidth / 2) bars.push(el);
                continue;
            }
            if (chosen.length >= MAX_SURFACES) continue;
            // Outermost only: a card inside a card would bury the inner one's text.
            let p = el.parentElement, nested = false;
            while (p && p !== document.body) { if (picked.has(p)) { nested = true; break; } p = p.parentElement; }
            if (nested) continue;
            if (!CARD_COLOURS.has(cs.backgroundColor)) continue;
            if (el.closest(SKIP)) continue;
            if (inScroller(el)) continue;
            const r = el.getBoundingClientRect();
            if (r.width < MIN_W || r.height < MIN_H) continue;
            chosen.push(el);
            picked.add(el);
        }
        topBars = bars;
        return chosen;
    }

    function rescan() {
        const cards = findCards();
        const keep = new Set(cards);
        surfaces.filter(s => !s.fixed && !keep.has(s.el)).forEach(dropSurface);
        const have = new Set(surfaces.map(s => s.el));
        cards.forEach(el => {
            if (have.has(el)) return;
            const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
            addSurface(el, CARD_MAX, Math.max(2, radius * 0.45), false);
        });
    }

    // ---------- the falling snow ----------
    const sky = document.createElement('canvas');
    sky.className = 'cc-snow-sky';
    sky.setAttribute('aria-hidden', 'true');
    const sctx = sky.getContext('2d');
    let W = 0, Hh = 0;
    function sizeSky() {
        W = innerWidth; Hh = innerHeight;
        sky.width = Math.round(W * DPR); sky.height = Math.round(Hh * DPR);
        sky.style.width = W + 'px'; sky.style.height = Hh + 'px';
    }
    const flakes = [];
    function flake(anywhere) {
        const r = 1 + Math.random() * 2.2;
        return {
            x: Math.random() * W, y: anywhere ? Math.random() * Hh : -6, r,
            vy: 18 + r * 11 + Math.random() * 8,
            phase: Math.random() * 6.28, sway: 8 + Math.random() * 14,
            a: 0.45 + Math.random() * 0.45,
        };
    }

    // All reads first, then all writes: interleaving them (read a box, move a
    // canvas, read the next box) would force a fresh layout per card, per frame.
    function measure() {
        coverLine = 0;
        for (const b of topBars) {
            const r = b.getBoundingClientRect();
            if (r.height > 0 && r.top < innerHeight / 3) coverLine = Math.max(coverLine, r.bottom);
        }
        rects = surfaces.map(s => s.el.getBoundingClientRect());
        const sx = scrollX, sy = scrollY;
        barTop = Infinity;
        surfaces.forEach((s, k) => {
            const r = rects[k];
            if (s.fixed && r.height > 0) barTop = r.top;
        });
        surfaces.forEach((s, k) => {
            const r = rects[k];
            // Hidden when the card isn't laid out (or collapsed), or once its
            // top edge has slid up under a sticky bar — the drift would paint
            // over the bar.
            const hide = r.width === 0 || (!s.fixed && (r.height < MIN_H || r.top - s.maxH < coverLine));
            if (hide !== s.hidden) { s.c.style.display = hide ? 'none' : ''; s.hidden = hide; }
            if (hide) return;
            size(s, Math.round(r.width));
            const H = s.maxH + 4;
            // +1 so the drift sits ON the card's 1px top border, not above it.
            const top = Math.round(r.top - H + 1 + (s.fixed ? 0 : sy));
            const left = Math.round(r.left + (s.fixed ? 0 : sx));
            if (top !== s.top || left !== s.left) {
                s.c.style.top = top + 'px';
                s.c.style.left = left + 'px';
                s.top = top; s.left = left;
            }
        });
    }

    let last = performance.now();
    function frame(now) {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        measure();
        sctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        sctx.clearRect(0, 0, W, Hh);
        sctx.fillStyle = '#fff';
        for (const f of flakes) {
            f.phase += dt * 1.3;
            f.y += f.vy * dt;
            const x = f.x + Math.sin(f.phase) * f.sway;
            let landed = false;
            for (let k = 0; k < surfaces.length && !landed; k++) {
                const s = surfaces[k], r = rects[k];
                if (!s.h || s.hidden || x < r.left || x > r.right) continue;
                // A card edge hidden under a sticky bar or behind the tab bar
                // can't catch snow — it would pile up where nobody can see.
                if (!s.fixed && (r.top - s.maxH < coverLine || r.top > barTop)) continue;
                const top = r.top - (s.h[Math.round((x - r.left) / COL)] || 0);
                if (f.y >= top && f.y <= r.top + 6) {
                    if (Math.random() < 0.85) deposit(s, x - r.left, f.r * 1.1);   // some melt on contact
                    landed = true;
                }
            }
            if (landed || f.y > Hh + 6) { Object.assign(f, flake(false)); continue; }
            sctx.globalAlpha = f.a;
            sctx.beginPath();
            sctx.arc(x, f.y, f.r, 0, 6.283);
            sctx.fill();
        }
        sctx.globalAlpha = 1;
        surfaces.forEach(draw);
        requestAnimationFrame(frame);
    }

    function start() {
        CARD_COLOURS = resolvedColours();
        document.body.appendChild(sky);
        sizeSky();
        addEventListener('resize', sizeSky);
        const bar = document.querySelector('.tab-bar');
        if (bar) addSurface(bar, BAR_MAX, 0, true);
        rescan();
        // Cards rendered after load (most pages build theirs from an API call).
        let t = null;
        // Only element changes count: a countdown ticking its text every
        // second (draft room, My Team's lock timer) would otherwise re-scan the
        // whole page every second. hidden/open catch cards revealed in place.
        const mine = n => n.nodeType !== 1 || n.classList.contains('cc-snow-pile');
        new MutationObserver(muts => {
            if (muts.every(m => m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(mine))) return;
            clearTimeout(t);
            t = setTimeout(rescan, 600);
        }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
        for (let i = 0; i < FLAKES; i++) flakes.push(flake(true));
        requestAnimationFrame(frame);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
