// Shared Weekly Recap client: rendering + the app-wide weekly popup. Loaded on
// every page via the navbar partial, so both the My Team card and the popup
// draw from one place. The popup fires once per "recap week" (opens Monday
// 07:00 local), the same window the server module documents. Exposes
// window.ccRecap for userHome.js to mount the inline card.
(function () {
    'use strict';

    function escapeHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function ordinal(n) {
        const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
        return n + (s[(v - 20) % 10] || s[v] || s[0]);
    }
    // Movement chip: ▲ climbed / ▼ slipped / – held.
    function movement(delta) {
        if (delta == null || delta === 0) return '<span class="recap-move flat">–</span>';
        if (delta > 0) return `<span class="recap-move up">▲${delta}</span>`;
        return `<span class="recap-move down">▼${-delta}</span>`;
    }
    function statTile(valueHtml, label) {
        return `<div class="stat"><span class="stat-value">${valueHtml}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
    }

    // One week's recap card body (narrative + optional UPSET badge + tiles).
    function cardHtml(r) {
        if (!r) return '';
        const tiles = [];
        tiles.push(statTile(String(r.score), 'Points this week'));
        if (r.rank != null) tiles.push(statTile(`${escapeHtml(ordinal(r.rank))} ${movement(r.rankDelta)}`, 'League rank'));
        if (r.vsLeagueAvg != null) {
            const tone = r.vsLeagueAvg > 0 ? 'up' : (r.vsLeagueAvg < 0 ? 'down' : 'flat');
            const txt = r.vsLeagueAvg > 0 ? `+${r.vsLeagueAvg}` : String(r.vsLeagueAvg);
            tiles.push(statTile(`<span class="recap-move ${tone}">${txt}</span>`, 'vs league avg'));
        }
        if (r.mvpTeam && r.mvpTeam.score > 0) {
            const tied = (r.mvpTeams && r.mvpTeams.length) ? r.mvpTeams : [r.mvpTeam];
            const logos = tied.map(t => t.logo ? `<img src="${escapeHtml(t.logo)}" alt="">` : '').join('');
            tiles.push(statTile(`${logos}${r.mvpTeam.score}`, `MVP: ${tied.map(t => t.school).join(' & ')}`));
        }
        const badge = r.isUpset ? `<span class="recap-badge">${window.ccIcon ? window.ccIcon('dice', { size: 16 }) : ''} Upset</span>` : '';
        return `
            <p class="recap-narrative">${escapeHtml(r.narrative)}${badge}</p>
            <div class="recap-stats">${tiles.join('')}</div>`;
    }

    function selectorHtml(recaps) {
        return recaps.map(r => `<option value="${r.effWeek}">${escapeHtml(r.label)}</option>`).join('');
    }

    async function fetchRecap(league, season, userId) {
        const res = await fetch(
            `/standings/recap/${encodeURIComponent(league)}/${encodeURIComponent(season)}/${encodeURIComponent(userId)}`,
            { headers: { 'Accept': 'application/json' } });
        if (!res.ok) return null;
        return res.json();
    }

    // Mount the full "Your Week" card (header + week selector + body) into `el`,
    // defaulting to the latest week. Returns the latest recap so the caller can
    // build a teaser (used by the My Team pill). Does not reveal `el` itself —
    // the caller controls that (collapsed behind the pill).
    function mountInline(el, data) {
        const recaps = (data && data.recaps) || [];
        if (!recaps.length) return null;
        el.innerHTML = `
            <div class="recap-head">
                <div class="header-title">Your Week</div>
                <label class="recap-week-picker">
                    <span class="recap-week-caption">Recap week</span>
                    <select recap-week aria-label="Recap week">${selectorHtml(recaps)}</select>
                </label>
            </div>
            <div class="recap-card" recap-body></div>`;
        const sel = el.querySelector('[recap-week]');
        const body = el.querySelector('[recap-body]');
        const paint = () => {
            const r = recaps.find(x => String(x.effWeek) === sel.value) || recaps[recaps.length - 1];
            body.innerHTML = cardHtml(r);
            if (window.ccHydrateIcons) window.ccHydrateIcons(body);
        };
        sel.addEventListener('change', paint);
        sel.value = String(recaps[recaps.length - 1].effWeek);
        paint();
        return recaps[recaps.length - 1];
    }

    // ---- Weekly popup: a swipe/tap "story" carousel -------------------------

    let openEl = null, lastFocused = null, prevBodyOverflow = '';
    function closePopup() {
        if (!openEl) return;
        const el = openEl; openEl = null;
        el.classList.remove('is-in');
        document.removeEventListener('keydown', onKey);
        document.body.style.overflow = prevBodyOverflow;   // release scroll lock
        const done = () => el.remove();
        el.addEventListener('transitionend', done, { once: true });
        setTimeout(done, 450);   // fallback if transitions don't fire
        // Return focus to whatever opened the popup (a11y).
        if (lastFocused && typeof lastFocused.focus === 'function') { try { lastFocused.focus(); } catch (e) { /* gone */ } }
        lastFocused = null;
    }
    function onKey(e) {
        if (!openEl) return;
        if (e.key === 'Escape') closePopup();
        else if (e.key === 'ArrowRight') openEl._next();
        else if (e.key === 'ArrowLeft') openEl._prev();
    }

    // Which slides get the mascot, and holding what. The greeting cheers; the
    // league-best beat gets the trophy; the league-worst gets the rain cloud
    // (drizzle on the ice pack, a slump, then he shrugs it off). Both mascots
    // have the rain cloud, so it needs no basketball fallback.
    const MASCOT_POSE = { hook: 'cheer', weekhigh: 'trophy', weeklow: 'raincloud' };

    // The pose for one slide, or null for no mascot. Two beats earn a
    // celebration: a new season high (Laces' Griddy, Dribbles' dunk-and-hang)
    // and sitting alone at #1 (Laces' Heisman, Dribbles cutting down the net). A shared
    // #1 is not theirs to celebrate.
    function mascotPose(s, recap, sport) {
        const hoops = sport === 'basketball';
        if (s.id === 'seasonhigh') return hoops ? 'dunkhang' : 'griddy';
        if (s.id === 'rank') {
            if (!recap || recap.rank !== 1 || recap.rankTie) return null;
            return hoops ? 'netcut' : 'heisman';
        }
        return MASCOT_POSE[s.id] || null;
    }

    // One story beat. Big number/emoji, optional team logo, or a narrative line.
    function slideHtml(s, ctaHref, sport, recap) {
        const logo = (Array.isArray(s.logos) && s.logos.length)
            ? `<div class="recap-slide-logos">${s.logos.map(u => `<img class="recap-slide-logo" src="${escapeHtml(u)}" alt="">`).join('')}</div>`
            : (s.logo ? `<img class="recap-slide-logo" src="${escapeHtml(s.logo)}" alt="">` : '');
        const big = s.big != null ? `<div class="recap-slide-big ${s.tone || 'neutral'}">${escapeHtml(s.big)}</div>` : '';
        const text = s.text ? `<p class="recap-slide-text">${escapeHtml(s.text)}</p>` : '';
        const sub = s.sub ? `<div class="recap-slide-sub">${escapeHtml(s.sub)}</div>` : '';
        // A slide may carry its own link ({ href, label }); `true` is the
        // weekly story's "See all weeks" back to My Team.
        const cta = (s.cta && typeof s.cta === 'object' && s.cta.href)
            ? `<a class="recap-popup-link recap-popup-cta" href="${escapeHtml(s.cta.href)}">${escapeHtml(s.cta.label || 'Open →')}</a>`
            : (s.cta && ctaHref) ? `<a class="recap-popup-link" href="${ctaHref}">See all weeks →</a>` : '';
        const pose = mascotPose(s, recap, sport);
        const mascot = (pose && !logo && window.ccMascot)
            ? `<div class="recap-slide-mascot">${window.ccMascot.html({ sport, pose, size: 'full' })}</div>` : '';
        // With a mascot, he stands beside the number instead of stacking above it,
        // so the slide stays as short as one without him. The kicker is text
        // only: its 15px icon (flame, snowflake, heartbreak) was all but
        // invisible on laptop and phone, and said nothing the words didn't.
        const body = mascot && big
            ? `<div class="recap-slide-hero">${mascot}<div class="recap-slide-hero-num">${big}${sub}</div></div>${text}`
            : `${mascot}${big}${text}${sub}`;
        return `<div class="recap-slide tone-${s.tone || 'neutral'}" data-slide-id="${s.id || ''}">
            <div class="recap-slide-kicker">${escapeHtml(s.kicker || '')}</div>
            ${logo}
            <div class="recap-slide-title">${escapeHtml(s.title || '')}</div>
            ${body}${cta}
        </div>`;
    }

    function showPopup(data, userId) {
        const recaps = (data && data.recaps) || [];
        if (!recaps.length) return;
        const latest = recaps[recaps.length - 1];
        const slides = (latest.slides && latest.slides.length) ? latest.slides
            : [{ id: 'only', icon: 'flame', kicker: 'Weekly Recap', title: latest.label, text: latest.narrative, tone: 'neutral', cta: true }];
        const ctaHref = userId ? `/userHome?user=${encodeURIComponent(userId)}` : null;
        openStory(slides, { ctaHref, recap: latest, league: data.league, label: 'Weekly recap' });
    }

    // The Regular Season Recap (modules/season-recap.js): the same story
    // player, its slides straight from the server. Its own links ride on the
    // slides, so there is no My Team CTA. The summary fields sit on `data`
    // itself, so it doubles as the mascot's `recap` (rank / rankTie).
    function showSeasonPopup(data) {
        if (!data || !data.ready || !(data.slides || []).length) return;
        openStory(data.slides, { ctaHref: null, recap: data, league: data.league, label: 'Regular season recap' });
    }

    function openStory(slides, opts) {
        if (openEl) { openEl.remove(); document.removeEventListener('keydown', onKey); openEl = null; }   // never stack
        lastFocused = document.activeElement;   // to restore on close
        const ctaHref = opts.ctaHref, latest = opts.recap;
        // Dribbles only ever greets a basketball league's recap; everyone else gets Laces.
        const sport = (window.ccLeague && window.ccLeague.sportOf && opts.league)
            ? window.ccLeague.sportOf(opts.league) : 'football';

        const el = document.createElement('div');
        el.className = 'recap-popup-backdrop';
        el.innerHTML = `
            <div class="recap-popup recap-story" role="dialog" aria-modal="true" aria-label="${escapeHtml(opts.label || 'Recap')}">
                <div class="recap-progress" aria-hidden="true">${slides.map(() => '<span></span>').join('')}</div>
                <span class="recap-sr" aria-live="polite"></span>
                <button type="button" class="recap-popup-close" aria-label="Close">&times;</button>
                <div class="recap-story-viewport">
                    <div class="recap-story-track">${slides.map(s => slideHtml(s, ctaHref, sport, latest)).join('')}</div>
                </div>
                <button type="button" class="recap-nav-hint left" aria-label="Previous">‹</button>
                <button type="button" class="recap-nav-hint right" aria-label="Next">›</button>
            </div>`;

        const track = el.querySelector('.recap-story-track');
        const bars = el.querySelectorAll('.recap-progress span');
        const slideEls = Array.from(track.children);
        const prevBtn = el.querySelector('.recap-nav-hint.left');
        const nextBtn = el.querySelector('.recap-nav-hint.right');
        const sr = el.querySelector('.recap-sr');
        let idx = 0;
        const showSlide = (i) => {
            idx = Math.max(0, Math.min(slides.length - 1, i));
            track.style.transform = `translateX(${-idx * 100}%)`;
            bars.forEach((b, n) => b.classList.toggle('filled', n <= idx));
            if (sr) sr.textContent = `Slide ${idx + 1} of ${slides.length}`;
            // Nothing to go back to on the first beat.
            if (prevBtn) prevBtn.style.visibility = idx === 0 ? 'hidden' : 'visible';
            // Replay the current slide's content animation each time it's shown:
            // drop the class off everyone, force a reflow, re-arm the active one.
            slideEls.forEach(s => s.classList.remove('is-active'));
            void slideEls[idx].offsetWidth;
            slideEls[idx].classList.add('is-active');
            // The mascot only moves while its own slide is on screen.
            if (window.ccMascot) slideEls.forEach((s, n) => window.ccMascot.setBusy(s, n === idx));
        };
        el._next = () => { if (idx < slides.length - 1) showSlide(idx + 1); else closePopup(); };
        el._prev = () => { if (idx > 0) showSlide(idx - 1); };
        if (prevBtn) prevBtn.addEventListener('click', (e) => { e.stopPropagation(); el._prev(); });
        if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); el._next(); });

        // Tap left third / right two-thirds to page; leave links + the close
        // button to their own handlers. Measure against the VIEWPORT (fixed) —
        // the track's own rect shifts with its translateX and would mis-zone.
        const viewport = el.querySelector('.recap-story-viewport');
        let swiped = false;   // set by a swipe so the synthesized click doesn't double-advance
        viewport.addEventListener('click', (e) => {
            if (swiped) { swiped = false; return; }
            if (e.target.closest('a')) return;
            const r = viewport.getBoundingClientRect();
            (e.clientX - r.left) < r.width * 0.33 ? el._prev() : el._next();
        });
        // Swipe on touch.
        let sx = null;
        el.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
        el.addEventListener('touchend', (e) => {
            if (sx == null) return;
            const dx = e.changedTouches[0].clientX - sx; sx = null;
            if (Math.abs(dx) > 40) { swiped = true; (dx < 0 ? el._next() : el._prev()); }
        });
        el.addEventListener('click', (e) => {
            if (e.target === el || e.target.closest('.recap-popup-close')) closePopup();
        });
        // Focus trap: keep Tab inside the dialog while it's open.
        el.addEventListener('keydown', (e) => {
            if (e.key !== 'Tab') return;
            const f = Array.from(el.querySelectorAll('button:not([disabled]), a[href]'))
                .filter(x => x.offsetParent !== null);
            if (!f.length) return;
            const first = f[0], last = f[f.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        });

        prevBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';   // lock background scroll
        document.body.appendChild(el);
        if (window.ccHydrateIcons) window.ccHydrateIcons(el);
        openEl = el;
        document.addEventListener('keydown', onKey);
        showSlide(0);
        void el.offsetWidth;             // reflow so the entrance transition runs
        el.classList.add('is-in');
        const closeBtn = el.querySelector('.recap-popup-close');
        if (closeBtn) closeBtn.focus();   // move focus into the dialog
    }

    // ---- Gating (mirror of modules/weekly-recap.js) -------------------------
    function recapWindowKey(date) {
        const d = new Date(date.getTime());
        const sinceMonday = (d.getDay() + 6) % 7;
        const b = new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday, 7, 0, 0, 0);
        if (d < b) b.setDate(b.getDate() - 7);
        const y = b.getFullYear(), m = String(b.getMonth() + 1).padStart(2, '0'), day = String(b.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    // Per sport: football Aug–Jan, basketball Nov–Apr.
    function isRecapSeason(date, sport) {
        const m = date.getMonth() + 1;
        if (sport === 'basketball') return m >= 11 || m <= 4;
        return m >= 8 || m === 1;
    }
    // The viewed league's sport, from the viewer's league seed (#558).
    function sportOfLeague(league) {
        try { return (window.ccLeague && window.ccLeague.sportOf && window.ccLeague.sportOf(league)) || 'football'; }
        catch (e) { return 'football'; }
    }

    // Per LEAGUE, since #319 let the popup follow the league being viewed.
    // One global key meant a two-league member got a single recap a week —
    // for whichever league they happened to open on Monday — and the other
    // league's recap was suppressed until the next week.
    const SEEN_KEY = 'ccRecapPopupSeen';
    const seenKeyFor = (league) => league ? SEEN_KEY + ':' + league : SEEN_KEY;

    // Decide + show the popup once per recap week. `force` (?recapPopup=1)
    // bypasses the gate for testing.
    async function maybeShowPopup(opts) {
        opts = opts || {};
        const now = new Date();
        const here = (location.pathname || '').replace(/\/+$/, '');
        if (!opts.force) {
            if (!isRecapSeason(now, opts.sport || sportOfLeague(opts.league))) return;
            if (here === '/userHome') return;                 // already visible there
            if (localStorage.getItem(seenKeyFor(opts.league)) === recapWindowKey(now)) return;
        }
        const data = await fetchRecap(opts.league, 'latest', opts.userId);
        if (!data || !(data.recaps || []).length) return;     // nothing to show yet — don't burn the key
        showPopup(data, opts.userId);
        if (!opts.force) localStorage.setItem(seenKeyFor(opts.league), recapWindowKey(now));
    }

    // ---- Regular Season Recap popup ----------------------------------------
    // Once per league and season, in December or January (the bowl season),
    // as soon as the server says it is ready (the CFP bracket is stored).
    // Football only: the route answers not-ready for a basketball league, and
    // asking at all is skipped so a hoops page load costs nothing.
    function isSeasonRecapWindow(date) {
        const m = date.getMonth() + 1;
        return m === 12 || m === 1;
    }
    // The football season a bowl-season date belongs to: December is that
    // year's, January the year before's. It is what the seen-key stores, so a
    // recap already seen is skipped without a request.
    function bowlSeasonOf(date) {
        return date.getMonth() === 0 ? date.getFullYear() - 1 : date.getFullYear();
    }
    const SEASON_SEEN_KEY = 'ccSeasonRecapSeen';
    const seasonSeenKeyFor = (league) => SEASON_SEEN_KEY + ':' + (league || '');

    async function fetchSeasonRecap(league, season, userId) {
        const res = await fetch(
            `/standings/season-recap/${encodeURIComponent(league)}/${encodeURIComponent(season)}/${encodeURIComponent(userId)}`,
            { headers: { 'Accept': 'application/json' } });
        if (!res.ok) return null;
        return res.json();
    }

    // Returns true once the season recap is OUT for this league (shown now,
    // or seen before), and the caller then shows no weekly popup: football's
    // weekly recaps end where this one begins — conference championship week
    // and the bowls included (Dec 2026). The weeks stay on My Team. `force`
    // (?seasonRecap=1, or ?seasonRecap=<season>) skips the gate and the key.
    async function maybeShowSeasonPopup(opts) {
        opts = opts || {};
        if ((opts.sport || sportOfLeague(opts.league)) === 'basketball') return false;
        const now = new Date();
        const key = seasonSeenKeyFor(opts.league);
        if (!opts.force) {
            if (!isSeasonRecapWindow(now)) return false;
            // Already seen this season: it is out, so the weekly popup stays
            // quiet too — no request needed to know that.
            try { if (localStorage.getItem(key) === String(bowlSeasonOf(now))) return true; } catch (e) { /* private mode: ask */ }
        }
        const data = await fetchSeasonRecap(opts.league, opts.season || 'latest', opts.userId);
        // Not ready (no bracket yet): nothing burned, ask again next page.
        if (!data || !data.ready) return false;
        showSeasonPopup(data);
        if (!opts.force) { try { localStorage.setItem(key, String(data.season)); } catch (e) { /* nowhere to remember it */ } }
        return true;
    }

    // ---- Season Recap popup (the whole season) ------------------------------
    // modules/full-season-recap.js: ready once the national champion is
    // stored, late January. Once per league and season, in January or
    // February. It supersedes the Regular Season Recap: when it is out, that
    // one is marked seen too, so the two never both pop.
    function isFullSeasonRecapWindow(date) {
        const m = date.getMonth() + 1;
        return m === 1 || m === 2;
    }
    // January and February belong to the season that started the August before.
    function finalSeasonOf(date) {
        return date.getMonth() <= 1 ? date.getFullYear() - 1 : date.getFullYear();
    }
    const FULL_SEEN_KEY = 'ccFullSeasonRecapSeen';
    const fullSeasonSeenKeyFor = (league) => FULL_SEEN_KEY + ':' + (league || '');

    async function fetchFullSeasonRecap(league, season, userId) {
        const res = await fetch(
            `/standings/full-season-recap/${encodeURIComponent(league)}/${encodeURIComponent(season)}/${encodeURIComponent(userId)}`,
            { headers: { 'Accept': 'application/json' } });
        if (!res.ok) return null;
        return res.json();
    }

    function showFullSeasonPopup(data) {
        if (!data || !data.ready || !(data.slides || []).length) return;
        // The full-screen story (public/season-story.js) when it is loaded and
        // the server sent its data; the card story otherwise.
        if (data.story && window.ccSeasonStory && window.ccSeasonStory.open(data)) return;
        openStory(data.slides, { ctaHref: null, recap: data, league: data.league, label: 'Season recap' });
    }

    // Returns true once the Season Recap is OUT for this league (shown now,
    // or seen before); the caller then offers neither the Regular Season
    // Recap nor the weekly popup. `force` (?fullSeasonRecap=1, or
    // ?fullSeasonRecap=<season>) skips the gate and the keys.
    async function maybeShowFullSeasonPopup(opts) {
        opts = opts || {};
        if ((opts.sport || sportOfLeague(opts.league)) === 'basketball') return false;
        const now = new Date();
        const key = fullSeasonSeenKeyFor(opts.league);
        if (!opts.force) {
            if (!isFullSeasonRecapWindow(now)) return false;
            try { if (localStorage.getItem(key) === String(finalSeasonOf(now))) return true; } catch (e) { /* private mode: ask */ }
        }
        const data = await fetchFullSeasonRecap(opts.league, opts.season || 'latest', opts.userId);
        // Not ready (no champion yet): nothing burned, ask again next page.
        if (!data || !data.ready) return false;
        showFullSeasonPopup(data);
        if (!opts.force) {
            try {
                localStorage.setItem(key, String(data.season));
                localStorage.setItem(seasonSeenKeyFor(opts.league), String(data.season));
            } catch (e) { /* nowhere to remember it */ }
        }
        return true;
    }

    window.ccRecap = { cardHtml, seenKeyFor, selectorHtml, fetchRecap, mountInline, showPopup, closePopup, maybeShowPopup, recapWindowKey, isRecapSeason, movement, ordinal, mascotPose,
        fetchSeasonRecap, showSeasonPopup, maybeShowSeasonPopup, isSeasonRecapWindow, bowlSeasonOf, seasonSeenKeyFor,
        fetchFullSeasonRecap, showFullSeasonPopup, maybeShowFullSeasonPopup, isFullSeasonRecapWindow, finalSeasonOf, fullSeasonSeenKeyFor };

    // App-wide auto-run: after the page's userState is in scope, offer the
    // weekly popup to the logged-in viewer (their own recap, not the profile
    // being viewed).
    if (typeof document !== 'undefined') {
        document.addEventListener('DOMContentLoaded', function () {
            try {
                const meta = window.userState && window.userState.user_metadata && window.userState.user_metadata.metadata;
                if (!meta || !meta.userId) return;
                // The league being viewed, not the Auth0 flag — a recap for
                // the league you are not looking at is just confusing.
                const league = (window.ccLeague && window.ccLeague.code())
                    || (meta.league === 'gg' ? 'graham-league' : 'claunts-league');
                const qs = new URLSearchParams(location.search);
                const force = qs.get('recapPopup') === '1';
                // The Regular Season Recap goes first; when it shows, the
                // weekly story waits for the next page load rather than
                // stacking on top of it. ?seasonRecap=1 forces it, and
                // ?seasonRecap=2025 forces a past season's.
                const sr = qs.get('seasonRecap');
                const seasonForce = !!sr && sr !== '0';
                // The whole-season Season Recap outranks both: once it is out
                // (late January) neither of the others pops. ?fullSeasonRecap=1
                // or =2025 forces it.
                const fr = qs.get('fullSeasonRecap');
                const fullForce = !!fr && fr !== '0';
                const yearOf = (v) => /^\d{4}$/.test(v || '') ? v : null;
                const next = function (seasonOut) {
                    // ?recapPopup=1 still forces the weekly one, for testing.
                    if (!seasonOut || force) window.ccRecap.maybeShowPopup({ league: league, userId: meta.userId, force: force });
                };
                const regular = function () {
                    return window.ccRecap.maybeShowSeasonPopup({
                        league: league, userId: meta.userId, force: seasonForce, season: yearOf(sr)
                    }).catch(function () { return false; }).then(next);
                };
                // A forced Regular Season Recap skips the full one, so each
                // demo param shows exactly its own story.
                if (seasonForce && !fullForce) { regular(); return; }
                window.ccRecap.maybeShowFullSeasonPopup({
                    league: league, userId: meta.userId, force: fullForce, season: yearOf(fr)
                }).catch(function () { return false; }).then(function (fullOut) {
                    if (!fullOut) regular();
                });
            } catch (e) { /* non-fatal */ }
        });
    }

    // Allow node/jest to exercise the pure gating helpers.
    if (typeof module !== 'undefined' && module.exports) module.exports = { recapWindowKey, isRecapSeason, isSeasonRecapWindow, bowlSeasonOf, isFullSeasonRecapWindow, finalSeasonOf };
})();
