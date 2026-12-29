var weekCode;
var userData;
var isMobile;
// The one active season (the server's active season via window.APP_YEAR), set by
// renderBento. Reused renderers (displayTeams/renderProfileChart/
// displaySchedule/ensureWeekSelected) read it instead of guessing with
// seasons.at(-1), so every part of the page keys off the same season.
var uhActiveYear;
var uhHasFrozenConfig = true;

// Escapes HTML special chars before interpolating values into innerHTML.
function escapeHtml(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function detectMobile() {
    if(/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/.test(navigator.userAgent)){
        // true for mobile device
        isMobile = true;
        console.log("mobile device");
    } else{
        // false for not mobile device
        isMobile = false;
        console.log("not mobile device");
    }
}

async function getUserProfile() {
    // A failed /profile still loads the team: getUser only needs the viewer
    // id, which the page already has, and skipping it left a blank page (#641).
    let response;
    try {
        response = await fetch(`/profile`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });
    } catch (e) {
        return getUser();
    }

    response.json().then(async data => {

        weekCode = window.localStorage.getItem("weekCode");
        const currentSelectedWeek = window.localStorage.getItem("week");
        var _rwSel = document.querySelector('[rivalry-week]');
        if (currentSelectedWeek && _rwSel) {
            _rwSel.value = window.localStorage.getItem("weekCode");
        }

        // Mirror the league being viewed into storage, which the by-league
        // fetches below still read. From ccLeague — the server's validated
        // answer (#319) — not from the Auth0 flag, which is binary and so
        // could only ever name one of the two football leagues.
        if (window.ccLeague && window.ccLeague.code()) {
            try { window.localStorage.setItem("leagueCode", window.ccLeague.code()); } catch (e) {}
        }

        // (An Admin-only block that set the <select> from localStorage used
        // to sit here, in four identical copies. ccLeague.syncSwitcher()
        // does it from the SERVER's answer now, which is the validated one —
        // these could point the dropdown at a stale stored league while the
        // page rendered a different one.)
        getUser();
    }).catch(() => getUser());
}

window.onload = function() {
    // The navbar partial (views/partials/navbar.ejs) owns its hamburger and the
    // "My team" link + userId caching.
    detectMobile();
    // A link that names a league (?league=, from the basketball Captain lock
    // push) opens THAT league's My Team. One login can hold a football and a
    // basketball franchise and this page shows the SELECTED one, so without
    // the switch the reminder would open the other sport's picker. selectLeague
    // reloads on success; a refusal (not your league) falls through to the
    // page as it is.
    if (uhSwitchToLinkedLeague()) return;
    getUserProfile();
};

function uhSwitchToLinkedLeague() {
    try {
        var want = new URLSearchParams(location.search).get('league');
        var lg = window.ccLeague;
        if (!want || !lg || typeof lg.selectLeague !== 'function' || typeof lg.selected !== 'function') return false;
        // Drop the param BEFORE switching: selectLeague reloads the same URL,
        // and a param left behind would switch back every time the manager
        // later picked another league from the navbar.
        var params = new URLSearchParams(location.search);
        params.delete('league');
        var qs = params.toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
        if (lg.selected() === want) return false;
        lg.selectLeague(want).then(function (ok) { if (!ok) getUserProfile(); }, function () { getUserProfile(); });
        return true;
    } catch (e) { return false; }
}

var _uhRivalryWeek = document.querySelector('[rivalry-week]');
if (_uhRivalryWeek) {
    _uhRivalryWeek.addEventListener('change', function () {
        var opt = this.options[this.selectedIndex];
        window.localStorage.setItem("week", opt.text);
        window.localStorage.setItem("weekCode", opt.value);
        if (window.ccCurrentWeek) window.ccCurrentWeek.pin();

        document.querySelector('.football-loader').style.display = "flex";
        document.querySelector('[schedule-body]').style.display = "none";
        displaySchedule(userData);
    });
}

async function getUser() {
    // No ?user= (a bookmark, a shared or stripped link) means the
    // viewer's own team, and the address bar is filled in so a refresh or a
    // share still names it (#641).
    const bento = document.getElementById('uh-bento');
    const viewerId = currentUserId();
    const target = window.ccUserHomeTarget.resolve(window.location.search, viewerId);
    const fail = () => {
        userData = null;
        if (bento) bento.innerHTML = window.ccUserHomeTarget.errorHtml(target.id, viewerId);
    };
    if (!target.id) return fail();
    if (target.search) {
        try { history.replaceState(history.state, '', window.location.pathname + target.search + window.location.hash); } catch (e) {}
    }

    let data;
    try {
        const response = await fetch(`/users/${encodeURIComponent(target.id)}`, {
            method: 'GET',
            headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
            }
        });
        if (!response.ok) return fail();
        data = await response.json();
    } catch (e) {
        return fail();
    }
    // An empty list is an id with no franchise in the league being viewed:
    // an old link, or another league's manager.
    if (!Array.isArray(data) || !data[0]) return fail();
    userData = data[0];
    renderBento(data[0]);
}

// The active season for the whole page: the user's entry matching the server's
// current season (window.APP_YEAR, the server's active season), else the latest season on
// the doc. Every tile keys off this ONE value so they never show different
// seasons at a flip.
function uhSeasonFor(user, year) {
    const seasons = (user && user.seasons) || [];
    return seasons.find(s => String(s.season) === String(year)) || seasons[seasons.length - 1] || {};
}

// ---------- My Team bento (#230 redesign, feat/my-team-redesign) ----------
// Renders the tile grid; each tile is a glance that opens a slide-over drawer,
// all keyed off the one active season (uhSeasonFor).
async function renderBento(data, yearOverride) {
    const bento = document.getElementById('uh-bento');
    if (!bento || !data) return;
    const currentYear = (window.APP_YEAR && String(window.APP_YEAR))
        || (data.seasons && data.seasons.length ? String(data.seasons[data.seasons.length - 1].season) : String(new Date().getFullYear()));
    const activeYear = yearOverride ? String(yearOverride) : currentYear;
    uhActiveYear = activeYear;   // reused renderers read this (see var decl)
    const isPastSeason = activeYear !== currentYear;
    if (isPastSeason && data.league) {
        try {
            const cfgRes = await fetch('/scoring-config/' + encodeURIComponent(data.league), { headers: { Accept: 'application/json' } });
            if (cfgRes.ok) {
                const cfgData = await cfgRes.json();
                uhHasFrozenConfig = (cfgData.frozenSeasons || []).includes(activeYear);
            } else { uhHasFrozenConfig = false; }
        } catch (_) { uhHasFrozenConfig = false; }
    } else {
        uhHasFrozenConfig = true;
    }
    const season = uhSeasonFor(data, activeYear);
    const manager = `${data.firstName || ''} ${data.lastName || ''}`.trim();
    const franchise = season.franchiseName || `${data.firstName || 'Unnamed'}'s Team`;
    document.title = ccLeague.title(franchise || manager);
    const own = currentUserId() && String(currentUserId()) === String(data._id);
    const pencil = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

    // Preseason: the active season (APP_YEAR) hasn't been *drafted* for this
    // manager yet — either there's no season entry at all, or the Season Roster
    // created one with an empty roster. Either way there's no roster or scoring to
    // key the live tiles off, so render a dedicated preseason grid (draft
    // countdown, get-ready checklist, last season, new game modes, franchise
    // history) instead of a bento that silently empties itself.
    const activeEntry = (data.seasons || []).find(s => String(s.season) === String(activeYear));
    const isPreseason = !activeEntry || !((activeEntry.teams || []).length);
    if (isPreseason) {
        renderPreseason(bento, data, activeYear, { manager, own, pencil, activeEntry });
        return;
    }

    const tile = (k, label, glance, span, affordance) => `<button class="uh-tile${span === 2 ? ' span2' : ''}" id="uh-tile-${k}" data-tile="${k}"><span class="uh-tlabel">${label}<span class="uh-chev">${affordance || '›'}</span></span><span class="uh-glance" id="uh-glance-${k}">${glance}</span></button>`;

    const draftedSeasons = (data.seasons || [])
        .filter(s => (s.teams || []).length)
        .sort((a, b) => Number(b.season) - Number(a.season));
    const showPicker = draftedSeasons.length > 1;
    const seasonPills = showPicker
        ? `<div class="uh-season-picker">${draftedSeasons.map(s => {
            const y = String(s.season);
            const isCurrent = y === activeYear;
            return '<button type="button" class="uh-season-pill' + (isCurrent ? ' active' : '') + '" data-season="' + escapeHtml(y) + '">' + escapeHtml(y) + '</button>';
        }).join('')}</div>`
        : '';

    bento.innerHTML =
        `<div class="uh-tile span2 uh-hero">
            <div class="uh-hero-av avatar avatar-lg" id="uh-hero-av"></div>
            <div class="uh-hero-meta">
                ${heroLeagueHtml()}
                <div class="uh-hero-name">${escapeHtml(franchise)}</div>
                <div class="uh-hero-sub">${escapeHtml(franchise ? ('Managed by ' + manager) : manager)}</div>
                <div class="uh-hero-stats" id="uh-hero-stats"></div>
                ${seasonPills}
            </div>
            ${own && !isPastSeason ? `<button class="uh-edit" edit-profile-btn type="button" aria-label="Edit profile" hidden>${pencil}</button>` : ''}
        </div>`
        + tile('matchup', isPastSeason ? 'H2H results' : 'This week · matchup', isPastSeason ? (activeYear + ' matchups') : (uhPoss(own, true) + ' current H2H matchup'), 2, isPastSeason ? 'Results ›' : 'Lineups ›')
        + (window.IS_BETTING_MEMBER && !isPastSeason ? `<a href="/betting" class="uh-tile" id="uh-tile-betting" style="text-decoration:none;"><span class="uh-tlabel">Betting<span class="uh-chev">›</span></span><span class="uh-glance" id="uh-glance-betting">Weekly parlays</span></a>` : '')
        + tile('roster', 'Roster · top performers', uhPoss(own, true) + ' 10 teams', 2, 'All 10 teams ›')
        + (isPastSeason ? '' : tile('captain', 'Captain', 'Double a team each week', 1))
        + (isPastSeason ? '' : tile('recap', own ? 'Your week' : 'Their week', 'Latest recap', 1))
        + tile('schedule', 'Schedule', isPastSeason ? (activeYear + ' schedule') : 'Up next', 1, 'Full schedule ›')
        + tile('games', 'Games', isPastSeason ? (activeYear + ' games') : "This week's games", 1, isPastSeason ? 'Games ›' : 'This week ›')
        + tile('trajectory', 'Trajectory', 'Season points', 1)
        + tile('draft', 'Draft grade', 'Preseason projection', 1);

    renderAvatar(document.getElementById('uh-hero-av'), data);
    const statsEl = document.getElementById('uh-hero-stats');
    let sh = '';
    // Rank only once the season has really been played, and share a placement on
    // a tie ("T-3rd") — computeRank owns both calls, since both need the league.
    try {
        const rank = await computeRank(data, activeYear);
        if (rank) sh += statTile(escapeHtml((rank.tie ? 'T-' : '') + ordinal(rank.rank)), `of ${rank.total} teams`);
    } catch (e) { /* rank optional */ }
    sh += statTile(String(season.cumulativeScore || 0), 'Total points');
    const bt = bestTeam(season);
    if (bt && bt.total > 0) sh += statTile(`<a href="/team?team=${bt.team.id}" style="color:inherit;text-decoration:none"><img src="${ccLogo(bt.team.logos)}" alt="">${bt.total}</a>`, `Best: ${escapeHtml(bt.team.school)}`);
    statsEl.innerHTML = sh;

    if (own && !isPastSeason) setupEditModal(data, season, true);

    bento.classList.add('cc-stagger');
    if (typeof ccCountUp === 'function') ccCountUp(bento);
    bento.querySelectorAll('[data-tile]').forEach(t => t.addEventListener('click', () => openDrawer(t.getAttribute('data-tile'))));
    setupDrawer();

    bento.querySelectorAll('.uh-season-pill').forEach(pill => {
        pill.addEventListener('click', () => renderBento(data, pill.getAttribute('data-season')));
    });

    UH_DRAWERS.recap = own ? 'Your week' : 'Their week';

    hydrateH2H(data, activeYear);
    if (!isPastSeason) {
        hydrateCaptain(data, activeYear);
        hydrateRecap(data, activeYear);
        hydrateBetting(data, activeYear);
    }
    hydrateDraft(data, activeYear, { live: !isPastSeason });
    hydrateRoster(data, activeYear);
    hydrateTrajectory(data, activeYear);
    hydrateGames(data, activeYear);

    if (!isPastSeason) maybePreviewWinReveal();
}

function maybePreviewWinReveal() {
    const r = new URLSearchParams(location.search).get('win');
    if (!r || typeof window.ccWinReveal !== 'function') return;
    const result = r === 'loss' ? 'loss' : r === 'tie' ? 'tie' : 'win';
    const samples = {
        win:  { oppLabel: 'Treyce W.', myScore: 142, oppScore: 130, bonus: 3 },
        loss: { oppLabel: 'Brock M.',  myScore: 118, oppScore: 141 },
        tie:  { oppLabel: 'Cole W.',   myScore: 126, oppScore: 126, bonus: 1 }
    };
    setTimeout(() => window.ccWinReveal(Object.assign({ result }, samples[result])), 500);
}

// ---------- Preseason My Team ----------
// The active season exists but hasn't been drafted (empty roster) — or doesn't
// exist yet. Instead of a self-emptying live grid, build a purposeful preseason
// page from data we already have: a draft countdown, a get-ready checklist, last
// season's recap, the league's new game modes (if any), and franchise history.
var uhCountdownTimer = null;

function renderPreseason(bento, data, activeYear, ctx) {
    const { manager, own, pencil, activeEntry } = ctx;
    const name = data.firstName || 'This manager';
    const franchise = (activeEntry && activeEntry.franchiseName) || `${data.firstName || 'Unnamed'}'s Team`;
    const hasName = !!(activeEntry && activeEntry.franchiseName);
    const hasPhoto = !!(data.avatarUrl);

    // Last completed season (with scores) for the recap tile.
    const prior = (data.seasons || [])
        .filter(s => String(s.season) !== String(activeYear) && (s.weeklyScore || []).length)
        .sort((a, b) => Number(b.season) - Number(a.season))[0];

    bento.innerHTML =
        // identity
        `<div class="uh-tile span2 uh-hero">
            <div class="uh-hero-av avatar avatar-lg" id="uh-hero-av"></div>
            <div class="uh-hero-meta">
                ${heroLeagueHtml()}
                <div class="uh-hero-name">${escapeHtml(franchise)}</div>
                <div class="uh-hero-sub">Managed by ${escapeHtml(manager)}</div>
                <div class="uh-hero-stats"><span class="uh-preseason-pill">${escapeHtml(activeYear)} preseason</span></div>
            </div>
            ${own ? `<button class="uh-edit" edit-profile-btn type="button" aria-label="Edit profile" hidden>${pencil}</button>` : ''}
        </div>`
        // draft countdown (hydrated async)
        + `<div class="uh-tile span2 uh-pre-draft${window.ccMascot ? ' has-mascot' : ''}" id="uh-pre-draft">
                ${window.ccMascot ? `<span class="uh-pd-mascot" aria-hidden="true">${window.ccMascot.html({ size: 'full' })}</span>` : ''}
                <span class="uh-tlabel">${uhPoss(own, true)} draft</span>
                <div class="uh-pd-body"><p class="uh-stub">Checking the draft schedule…</p></div>
            </div>`
        // get draft-ready checklist — a personal to-do, so own profile only
        + (own ? preChecklistHtml(hasName, hasPhoto, activeYear) : '')
        // last season recap
        + preRecapHtml(prior, own, name)
        // new game modes (hydrated async; hidden until confirmed on)
        + `<div class="uh-tile span2 uh-pre-modes" id="uh-pre-modes" hidden></div>`
        // franchise history
        + preHistoryHtml(data, activeYear, own);

    renderAvatar(document.getElementById('uh-hero-av'), data);
    bento.classList.add('cc-stagger');
    if (typeof ccCountUp === 'function') ccCountUp(bento);
    // Name is editable only once the manager has an active-season entry to write
    // it onto; before that only the photo can be set.
    if (own) setupEditModal(data, activeEntry || {}, !!activeEntry);

    // Mark the scoring rules as reviewed (per season) when the manager opens them
    // — flips the checklist item to done on their next visit.
    const rulesLink = document.getElementById('uh-rules-link');
    if (rulesLink) rulesLink.addEventListener('click', () => {
        try { window.localStorage.setItem('cc_seen_rules_' + activeYear, '1'); } catch (e) { /* private mode */ }
    });

    // Franchise history: expand/collapse the teams beyond the first four.
    bento.querySelectorAll('.uh-hist-more').forEach(btn => btn.addEventListener('click', () => {
        const teams = btn.closest('.uh-hist-teams');
        if (!teams) return;
        const open = teams.classList.toggle('is-open');
        btn.textContent = open ? 'Show less' : btn.getAttribute('data-more');
    }));

    hydratePreseasonDraft(data, activeYear);
    hydratePreseasonModes(data, activeYear);
}

function preChecklistHtml(hasName, hasPhoto, activeYear) {
    // "Reviewed the rules" is tracked per-season in localStorage, flipped on when
    // the manager opens /rules from the Read link (wired in renderPreseason).
    let seenRules = false;
    try { seenRules = window.localStorage.getItem('cc_seen_rules_' + activeYear) === '1'; } catch (e) { /* private mode */ }
    const done = (hasName ? 1 : 0) + (hasPhoto ? 1 : 0) + (seenRules ? 1 : 0);
    const pct = Math.round((done / 3) * 100);
    const row = (isDone, title, desc, go) =>
        `<li class="${isDone ? 'is-done' : ''}"><span class="uh-box ${isDone ? 'done' : 'todo'}">${isDone ? '✓' : '○'}</span>`
        + `<span class="uh-ci"><span class="uh-ci-t">${title}</span><span class="uh-ci-d">${desc}</span></span>${go || ''}</li>`;
    return `<div class="uh-tile uh-pre-check">
        <span class="uh-tlabel">Get draft-ready</span>
        <div class="uh-check-prog"><span class="uh-bar"><i style="width:${pct}%"></i></span><b>${done} / 3</b></div>
        <ul class="uh-checks">
            ${row(hasName, 'Name your franchise', hasName ? 'Set — you’re on the board.' : 'Stand out in the standings.')}
            ${row(hasPhoto, 'Add a profile photo', hasPhoto ? 'Looking sharp.' : 'Put a face to the trash talk.')}
            ${row(seenRules, 'Review the scoring rules', seenRules ? 'Reviewed — you know how bonuses stack.' : 'Know how bonuses stack before you pick.', seenRules ? '' : '<a class="uh-ci-go" id="uh-rules-link" href="/rules">Read ›</a>')}
        </ul>
    </div>`;
}

function preRecapHtml(prior, own, name) {
    if (!prior) {
        const firstNote = own
            ? 'This is your first Campus Clash season — welcome. Your story starts at the draft.'
            : `This is ${escapeHtml(name)}’s first Campus Clash season. Their story starts at the draft.`;
        return `<div class="uh-tile uh-pre-recap">
            <span class="uh-tlabel">${uhPoss(own, true)} history</span>
            <p class="uh-stub">${firstNote}</p>
        </div>`;
    }
    const bt = bestTeam(prior);
    let cum = 0; const series = [];
    weeklyColumns(prior).forEach(c => { if (!c.entry) return; cum += c.entry.score || 0; series.push(cum); });
    const spark = series.length >= 2 ? `<div class="uh-pre-spark">${uhSpark(series, 240, 40, '#5BD08D')}</div>` : '';
    const bestStat = (bt && bt.total > 0)
        ? `<div class="uh-pre-stat"><span class="uh-pre-stat-v"><a href="/team?team=${bt.team.id}" style="color:inherit;text-decoration:none"><img src="${ccLogo(bt.team.logos)}" alt="">${bt.total}</a></span><span class="uh-pre-stat-k">Best: ${escapeHtml(bt.team.school)}</span></div>`
        : '';
    return `<div class="uh-tile uh-pre-recap">
        <span class="uh-tlabel">${uhPoss(own, true)} ${escapeHtml(prior.season)} season</span>
        <div class="uh-pre-recap-stats">
            <div class="uh-pre-stat"><span class="uh-pre-stat-v num">${prior.cumulativeScore || 0}</span><span class="uh-pre-stat-k">Total points</span></div>
            ${bestStat}
        </div>
        ${spark}
    </div>`;
}

function preHistoryHtml(data, activeYear, own) {
    const past = (data.seasons || [])
        .filter(s => String(s.season) !== String(activeYear) && (s.teams || []).length)
        .sort((a, b) => Number(b.season) - Number(a.season));
    if (!past.length) return '';
    const rows = past.map(s => {
        const teams = s.teams || [];
        // Star the season's top scorer (not the draft-order first pick). Lead with
        // it (starred, with its points), then the rest in draft order.
        const best = bestTeam(s);
        const bestId = (best && best.total > 0) ? best.team.id : null;
        const ordered = (bestId != null ? [best.team] : [])
            .concat(teams.filter(t => bestId == null || Number(t.id) !== Number(bestId)));
        // Render every team; chips past the first 4 are hidden until the manager
        // taps "+N more" (wired in renderPreseason to toggle the row open).
        const chips = ordered.map((t, i) => {
            const isBest = bestId != null && Number(t.id) === Number(bestId);
            const pts = isBest ? ` <span class="uh-hist-pts num">${best.total}</span>` : '';
            return `<a href="/team?team=${t.id}" class="uh-hist-chip${isBest ? ' r1' : ''}${i >= 4 ? ' uh-hist-extra' : ''}" style="color:inherit;text-decoration:none">${isBest ? '<span class="uh-hist-star">★</span>' : ''}${escapeHtml(t.school)}${pts}</a>`;
        }).join('');
        const moreN = ordered.length - 4;
        const more = moreN > 0 ? `<button type="button" class="uh-hist-more" data-more="+${moreN} more">+${moreN} more</button>` : '';
        // Seasons before franchise naming existed have no name — show nothing
        // rather than a hollow "Unnamed franchise" label.
        const franHtml = s.franchiseName ? `<div class="uh-hist-fran">${escapeHtml(s.franchiseName)}</div>` : '';
        return `<div class="uh-hist-row">
            <div class="uh-hist-year num">’${String(s.season).slice(2)}</div>
            <div class="uh-hist-body">${franHtml}<div class="uh-hist-teams">${chips}${more}</div></div>
        </div>`;
    }).join('');
    return `<div class="uh-tile span2 uh-pre-hist">
        <span class="uh-tlabel">${uhPoss(own, true)} franchise history</span>
        <div class="uh-hist">${rows}</div>
        <p class="uh-hist-note">★ marks ${uhPoss(own)} top scorer that year</p>
    </div>`;
}

// The commissioner's draft-night call link, re-checked before it becomes an
// href (server-side validation lives in modules/draft-call-link.js — this is the
// belt-and-braces pass, so a `javascript:` value can never render as a link).
// Returns a safe URL string, or null when there's no usable link.
function draftCallLink(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    let u;
    try { u = new URL(raw.trim()); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
}

// Draft countdown tile: fetch the league's draft for the active season, then
// show a live countdown + format/pick meta + a Draft Room CTA and the
// commissioner's video call link (or a graceful "not scheduled yet" state).
async function hydratePreseasonDraft(user, activeYear) {
    const wrap = document.getElementById('uh-pre-draft');
    if (!wrap) return;
    const own = uhOwns(user);
    const name = user.firstName || 'This manager';
    const body = wrap.querySelector('.uh-pd-body');
    let draft = null;
    try {
        const r = await fetch(`/draft/${encodeURIComponent(user.league)}/${encodeURIComponent(activeYear)}`, { headers: { Accept: 'application/json' } });
        if (r.ok) draft = await r.json();
    } catch (e) { /* fall through to the not-scheduled state */ }

    if (!draft || !draft._id) {
        body.innerHTML = `<h2 class="uh-pd-h">Draft not scheduled yet</h2>
            <p class="uh-pd-sub">${own ? 'Your' : 'The'} commissioner hasn’t set the ${escapeHtml(activeYear)} draft date. Hang tight — it’ll show up here.</p>`;
        return;
    }

    const order = (draft.draftOrder || []).map(String);
    const myPick = order.indexOf(String(user._id));
    const managers = order.length;
    const when = draft.scheduledAt ? new Date(draft.scheduledAt) : null;
    // Central, and said so — the league spans time zones and every other date
    // in the app is Central too.
    const fmtDate = when ? when.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }) + ' CT' : null;
    const meta = [
        fmtDate ? `<span>📅 <b>${escapeHtml(fmtDate)}</b></span>` : '',
        `<span>${draft.snake ? '🐍 <b>Snake</b>' : '<b>Linear</b>'} · ${draft.totalRounds || 10} rounds</span>`,
        managers ? `<span>👥 <b>${managers}</b> managers</span>` : '',
        myPick >= 0 ? `<span>🎯 ${own ? 'You pick' : escapeHtml(name) + ' picks'} <b>${escapeHtml(ordinal(myPick + 1))}</b></span>` : ''
    ].filter(Boolean).join('');
    const call = draftCallLink(draft.callUrl);
    const cta = `<div class="uh-pd-ctas">
            <a class="uh-pd-cta" href="/draft-room">Enter the Draft Room →</a>
            ${call ? `<a class="uh-pd-cta alt" href="${escapeHtml(call)}" target="_blank" rel="noopener noreferrer">${window.ccIcon ? window.ccIcon('video', { size: 17 }) : ''}Join the call</a>` : ''}
        </div>`;

    if (when && when.getTime() > Date.now()) {
        body.innerHTML = `<h2 class="uh-pd-h">Draft night is almost here</h2>
            <div class="uh-clock">
                ${['Days', 'Hrs', 'Min', 'Sec'].map((l, i) => `<div class="uh-unit"><div class="uh-unit-n num" data-u="${i}">–</div><div class="uh-unit-l">${l}</div></div>`).join('')}
            </div>
            <div class="uh-pd-meta">${meta}</div>${cta}`;
        startCountdown(when.getTime(), wrap);
    } else {
        body.innerHTML = `<h2 class="uh-pd-h">${uhPoss(own, true)} draft is set up</h2>
            <div class="uh-pd-meta">${meta}</div>${cta}`;
    }
}

function startCountdown(targetMs, wrap) {
    if (uhCountdownTimer) { clearInterval(uhCountdownTimer); uhCountdownTimer = null; }
    const set = (i, v) => { const el = wrap.querySelector(`[data-u="${i}"]`); if (el) el.textContent = v; };
    const p2 = n => String(n).padStart(2, '0');
    const tick = () => {
        let s = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
        set(0, Math.floor(s / 86400)); s %= 86400;
        set(1, p2(Math.floor(s / 3600))); s %= 3600;
        set(2, p2(Math.floor(s / 60)));
        set(3, p2(s % 60));
        if (targetMs - Date.now() <= 0 && uhCountdownTimer) { clearInterval(uhCountdownTimer); uhCountdownTimer = null; }
    };
    tick();
    uhCountdownTimer = setInterval(tick, 1000);
}

// New game modes tile: only for leagues that have H2H and/or Captain on for the
// active season. Reads the same per-season engagement config the scoring job and
// standings use, so it stays in lockstep (and never shows for a classic league).
async function hydratePreseasonModes(user, activeYear) {
    const tile = document.getElementById('uh-pre-modes');
    if (!tile || !user.league) return;
    let eng = null;
    try {
        const r = await fetch(`/scoring-config/${encodeURIComponent(user.league)}?season=${encodeURIComponent(activeYear)}`, { headers: { Accept: 'application/json' } });
        if (r.ok) { const c = await r.json(); eng = c.engagement || null; }
    } catch (e) { /* stays hidden */ }
    if (!eng || !(eng.h2hEnabled || eng.captainEnabled)) return;

    const own = uhOwns(user);
    const cards = [];
    if (eng.captainEnabled) cards.push(`<div class="uh-mode">
        <div class="uh-mode-h"><span class="uh-mode-i cap">©</span>Captain pick<span class="uh-mode-b cap">×${eng.captainMultiplier || 2}</span></div>
        <div class="uh-mode-d">Each week, ${own ? 'name one of your teams' : 'a manager names one team'} captain — its points count <b>double</b>. A boom-or-bust roster swings games.</div>
    </div>`);
    if (eng.h2hEnabled) cards.push(`<div class="uh-mode">
        <div class="uh-mode-h"><span class="uh-mode-i h2h">${window.ccIcon ? window.ccIcon('swords', { size: 16 }) : '⚔'}</span>Head-to-head<span class="uh-mode-b h2h">+${eng.h2hWinBonus || 3}</span></div>
        <div class="uh-mode-d">${own ? 'You’re' : 'Each manager is'} matched against a different manager every week. Outscore them for a <b>+${eng.h2hWinBonus || 3}</b> win bonus${own ? ' on top of your points' : ''}.${eng.h2hTieBonus > 0 ? ` A tie earns <b>+${eng.h2hTieBonus}</b> each.` : ''}</div>
    </div>`);

    tile.innerHTML = `<span class="uh-tlabel">New in ${escapeHtml(activeYear)}<span class="uh-mode-only">This league</span></span>
        <p class="uh-modes-intro">${cards.length > 1 ? 'Two new ways' : 'A new way'} to score this season — worth knowing before the draft.</p>
        <div class="uh-modes">${cards.join('')}</div>`;
    tile.hidden = false;
}

// Roster → Roster tile. Glance shows your top performers — or, before any
// points, each team's next game (uhRosterNextUp); drawer lists all teams
// as cards (points + share bar) then the full week-by-week grid (reused
// displayTeams). Sums per-team points from this season's weekly scoreByTeam.
function hydrateRoster(user, activeYear) {
    const tile = document.getElementById('uh-tile-roster');
    const season = uhSeasonFor(user, activeYear);
    const teams = season.teams || [];
    if (!teams.length) { if (tile) tile.hidden = true; return; }

    const totalById = {};
    (season.weeklyScore || []).forEach(e => (e.scoreByTeam || []).forEach(st => {
        totalById[st.teamId] = (totalById[st.teamId] || 0) + (st.score || 0);
    }));
    const cards = teams.map(t => ({ t, pts: Math.round((totalById[t.id] || 0) * 10) / 10 })).sort((a, b) => b.pts - a.pts);
    const top = cards[0];

    const g = document.getElementById('uh-glance-roster');
    if (g) {
        g.innerHTML = top && top.pts > 0
            ? `<span class="uh-rg">${cards.slice(0, 4).map((c, i) => `<a href="/team?team=${c.t.id}" class="uh-rg-row" style="color:inherit;text-decoration:none"><img src="${ccLogo(c.t.logos)}" alt=""><span class="uh-rg-nm">${escapeHtml(c.t.school)}${i === 0 ? ' <span class="uh-rg-star">★</span>' : ''}</span><span class="uh-rg-pts num">${c.pts}</span></a>`).join('')}</span>`
            : uhRosterLogosHtml(teams, uhOwns(user));
        // Nothing banked yet (#638): what is coming beats an empty ranking.
        if (!(top && top.pts > 0)) uhRosterNextUp(g, season, teams, activeYear);
    }

    uhDrawer.roster = (body) => {
        const max = (cards[0] && cards[0].pts) || 1;
        const list = cards.map(c => `<a class="uh-rc" href="/team?team=${c.t.id}">
            <img src="${ccLogo(c.t.logos)}" alt="">
            <span class="uh-rc-meta"><span class="uh-rc-nm">${escapeHtml(c.t.school)}</span><span class="uh-rc-bar"><i style="width:${Math.round((c.pts / max) * 100)}%"></i></span></span>
            <span class="uh-rc-pts num">${c.pts}</span></a>`).join('');
        body.innerHTML = `<div class="uh-seg">
                <button type="button" class="uh-seg-btn active" data-view="cards">Sorted</button>
                <button type="button" class="uh-seg-btn" data-view="grid">Week by week</button>
            </div>
            <div class="uh-roster-cards" data-view-panel="cards">${list}</div>
            <div data-view-panel="grid" hidden><div class="table-wrapper"><table class="fl-table"><thead user-table-head></thead><tbody user-table-body></tbody></table></div></div>`;
        displayTeams(user);   // fills the grid (hidden until toggled)
        const segs = body.querySelectorAll('.uh-seg-btn');
        segs.forEach(b => b.addEventListener('click', () => {
            segs.forEach(x => x.classList.toggle('active', x === b));
            const v = b.getAttribute('data-view');
            body.querySelectorAll('[data-view-panel]').forEach(p => { p.hidden = p.getAttribute('data-view-panel') !== v; });
        }));
    };
}

// The roster as a strip of logos — the glance when there is nothing to rank
// and no game to show.
function uhRosterLogosHtml(teams, own) {
    const logos = teams.map(t => `<img src="${ccLogo(t.logos)}" alt="" title="${escapeHtml(t.school || '')}">`).join('');
    return `<span class="uh-games-logos">${logos}</span><span class="uh-glance-sub uh-games-wk">${uhPoss(own, true)} ${teams.length} teams</span>`;
}

// Before any points: each team's next game this week as logo rows —
// [logo] [2×] vs [logo] · tip — from the basketball week the Games tile reads.
// Basketball only: football's week payload carries no opponent logos, and its
// pre-points window is the offseason. Any failure keeps the logo strip.
async function uhRosterNextUp(glance, season, teams, activeYear) {
    const hw = window.ccHoopsWeekGames, nu = window.ccRosterNextUp;
    if (!hw || !nu || !(window.ccLeague && window.ccLeague.sport && window.ccLeague.sport() === 'basketball')) return;
    try {
        const cw = window.ccCurrentWeek;
        const week = (cw && cw.get ? await cw.get(activeYear).catch(() => null) : null) || 1;
        const d = await hw.load(activeYear, week, teams.map(t => t.id));
        if (!d) return;
        // A repaint (season pill) while this was loading replaced the tile.
        if (!glance.isConnected) return;
        // No multiplier = Captain is off in this league: no 2× on anything.
        const list = nu.rows(teams, d.games, d.captainMultiplier ? hw.captainFor(season, week) : null);
        const html = nu.html(list, { logoOf: t => ccLogo(t.logos), multiplier: d.captainMultiplier });
        if (!html) return;
        glance.innerHTML = html;
        // Nothing here is a "top performer" yet; say what the tile shows.
        const tile = glance.closest('.uh-tile');
        const label = tile && tile.querySelector('.uh-tlabel');
        if (label && label.firstChild && label.firstChild.nodeType === 3) label.firstChild.nodeValue = 'Roster · next up';
    } catch (e) { /* keep the logo strip */ }
}

// Trajectory → Trajectory tile. Glance shows total points; drawer hosts the
// cumulative-points line chart (reused renderProfileChart).
function hydrateTrajectory(user, activeYear) {
    const tile = document.getElementById('uh-tile-trajectory');
    const season = uhSeasonFor(user, activeYear);
    if (!(season.weeklyScore || []).length) { if (tile) tile.hidden = true; return; }

    const g = document.getElementById('uh-glance-trajectory');
    if (g) {
        let cum = 0; const series = [];
        (typeof weeklyColumns === 'function' ? weeklyColumns(season) : []).forEach(c => { if (!c.entry) return; cum += c.entry.score || 0; series.push(cum); });
        g.innerHTML = `<span class="uh-traj-g"><b class="uh-traj-num num">${season.cumulativeScore || 0}</b><span class="uh-glance-sub">total points</span></span>${series.length >= 2 ? `<span class="uh-traj-spark">${uhSpark(series, 260, 34, '#5BD08D')}</span>` : ''}`;
    }

    uhDrawer.trajectory = async (body) => {
        body.innerHTML = `<div class="uh-drawer-stats" id="uh-traj-stats"></div>
            <div class="profile-chart-section" profile-chart-section hidden><div class="profile-chart-wrap"><canvas id="profile-chart"></canvas></div></div>
            <p class="uh-stub" id="uh-traj-empty" hidden>Not enough scored weeks yet to chart a trend.</p>`;
        renderProfileChart(user);
        const section = body.querySelector('[profile-chart-section]');
        if (section && section.hidden) { const e = body.querySelector('#uh-traj-empty'); if (e) e.hidden = false; }

        // Summary row: total points, best single week, finish + gap to the
        // rest of the league (fetched from the same league standings the hero
        // rank uses, so it stays scoped to the active season).
        const statsEl = body.querySelector('#uh-traj-stats');
        if (!statsEl) return;
        let bestWk = 0;
        (season.weeklyScore || []).forEach(w => { if ((w.score || 0) > bestWk) bestWk = w.score || 0; });
        let html = statTile(String(season.cumulativeScore || 0), 'Total points');
        if (bestWk > 0) html += statTile(String(bestWk), 'Best week');
        try {
            const res = await fetch(`/users/league/${encodeURIComponent(user.league)}?season=${encodeURIComponent(activeYear)}`, { headers: { Accept: 'application/json' } });
            if (res.ok) {
                const ranked = (await res.json())
                    .map(u => ({ id: u._id, score: ccSeasonOf.seasonOrEmpty(u, activeYear).cumulativeScore || 0 }))
                    .sort((a, b) => b.score - a.score);
                const idx = ranked.findIndex(r => r.id === user._id);
                if (idx >= 0) {
                    html += statTile(`${escapeHtml(ordinal(idx + 1))} of ${ranked.length}`, 'Finish');
                    if (idx === 0 && ranked[1]) html += statTile(`+${ranked[0].score - ranked[1].score}`, 'Lead over 2nd');
                    else if (idx > 0) html += statTile(`−${ranked[0].score - ranked[idx].score}`, 'Behind leader');
                }
            }
        } catch (e) { /* stats degrade to points-only */ }
        statsEl.innerHTML = html;
        if (typeof ccCountUp === 'function') ccCountUp(statsEl);
    };
}

// Games → Games tile. Glance names the selected week; drawer hosts a week picker
// + this week's game cards for your rostered teams (reused displaySchedule).
async function hydrateGames(user, activeYear) {
    const tile = document.getElementById('uh-tile-games');
    const season = uhSeasonFor(user, activeYear);
    if (!(season.teams || []).length) { if (tile) tile.hidden = true; return; }
    // A basketball league has its own weeks and games (#501) — and must not
    // touch football's week storage below, which carries no sport.
    if (window.ccHoopsWeekGames && window.ccLeague && window.ccLeague.sport && window.ccLeague.sport() === 'basketball') {
        return window.ccHoopsWeekGames.hydrate({
            season: activeYear, seasonEntry: season, roster: season.teams,
            glanceEl: document.getElementById('uh-glance-games'),
            poss: uhPoss(uhOwns(user)), logoOf: t => ccLogo(t.logos),
            setDrawer: fn => { uhDrawer.games = fn; }
        });
    }
    // weekCode isn't season-scoped — reset it when the active season changes so a
    // new season doesn't inherit last season's selected week (e.g. Postseason).
    if (window.localStorage.getItem('weekSeason') !== String(activeYear)) {
        window.localStorage.removeItem('weekCode');
        window.localStorage.removeItem('week');
        window.localStorage.setItem('weekSeason', String(activeYear));
    }
    await ensureWeekSelected(user);

    // Resting state: only the logos of your teams that actually play this week.
    const g = document.getElementById('uh-glance-games');
    const label = window.localStorage.getItem('week') || 'This week';
    if (g) g.innerHTML = `<span class="uh-glance-sub uh-games-wk">${escapeHtml(label)}</span>`;
    if (g) {
        try {
            let week = (window.localStorage.getItem('weekCode') || 'week-1').substring(5);
            let seasonType = 'regular';
            if (week === '17') { seasonType = 'postseason'; week = 1; }
            const roster = season.teams || [];
            const byTeam = await getGamesByTeam(seasonType, week, roster.map(t => t.id));
            const playing = roster.filter(t => (byTeam.get(String(t.id)) || []).length);
            if (playing.length) {
                const logos = playing.map(t => `<a href="/team?team=${t.id}" style="color:inherit;text-decoration:none"><img src="${ccLogo(t.logos)}" alt=""></a>`).join('');
                g.innerHTML = `<span class="uh-games-logos">${logos}</span><span class="uh-glance-sub uh-games-wk">${playing.length} of ${uhPoss(uhOwns(user))} teams · ${escapeHtml(label)}</span>`;
            } else {
                g.innerHTML = `<span class="uh-glance-sub">No games for ${uhPoss(uhOwns(user))} teams · ${escapeHtml(label)}</span>`;
            }
        } catch (e) { /* keep the week label */ }
    }

    uhDrawer.games = (body) => {
        const weeks = [];
        for (let w = 1; w <= 16; w++) weeks.push(['week-' + w, 'Week ' + w]);
        weeks.push(['week-17', 'Postseason']);
        const cur = window.localStorage.getItem('weekCode') || 'week-1';
        body.innerHTML = `<label class="uh-games-pick"><select uh-games-week aria-label="Week">${weeks.map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
            <div class="football-loader" style="display:none">${window.ccMascot ? `<span class="ccm-loader-slot">${window.ccMascot.html({ sport: 'football', size: 'head', busy: true })}</span>` : '<div class="football-icon">🏈</div>'}<p class="loading-text">Scouting for games...</p></div>
            <div class="schedule-grid" schedule-body data-page-sport="football"><div id="no-games-container"></div></div>`;
        const sel = body.querySelector('[uh-games-week]');
        const run = () => {
            const loader = body.querySelector('.football-loader'); if (loader) loader.style.display = 'flex';
            const sb = body.querySelector('[schedule-body]'); if (sb) sb.style.display = 'none';
            displaySchedule(user);
        };
        sel.addEventListener('change', () => {
            const label = sel.options[sel.selectedIndex].text;
            window.localStorage.setItem('weekCode', sel.value);
            window.localStorage.setItem('week', label);
            if (window.ccCurrentWeek) window.ccCurrentWeek.pin();
            const wk = g && g.querySelector('.uh-games-wk'); if (wk) wk.textContent = label;
            run();
        });
        run();
    };
}

// Second-person copy ("Your", "You") only fits the viewer's own profile. When
// viewing another manager, fall back to neutral third-person ("Their"). These
// are function declarations so they hoist for use by the render/hydrate fns
// defined above. Ownership is resolved from the profile user's _id vs. session.
function uhOwns(user) { return !!(user && currentUserId() && String(currentUserId()) === String(user._id)); }
function uhPoss(own, cap) { return own ? (cap ? 'Your' : 'your') : (cap ? 'Their' : 'their'); }

var UH_DRAWERS = {
    matchup: 'This week · matchup', roster: 'Roster', captain: 'Captain',
    recap: 'Your week', schedule: 'Schedule', trajectory: 'Trajectory',
    draft: 'Draft grade', games: 'Games'
};
// key -> function(bodyEl) that fills the drawer body. Populated by the hydrators.
var uhDrawer = {};

// Compact win-probability bar for a tile glance (you% on the left).
function uhMiniBar(youPct) {
    youPct = Math.round(youPct);
    const opp = 100 - youPct;
    const tone = (a, b) => a > b ? 'fav' : a < b ? 'dog' : 'even';
    return `<span class="uh-mug-bar"><span class="uh-mug-pct ${tone(youPct, opp)}">${youPct}%</span><span class="uh-mug-track"><i class="${tone(youPct, opp)}" style="width:${youPct}%"></i><i class="r ${tone(opp, youPct)}" style="width:${opp}%"></i></span><span class="uh-mug-pct ${tone(opp, youPct)}">${opp}%</span></span>`;
}

// Tiny inline sparkline (cumulative-points trend) for the Trajectory glance.
function uhSpark(pts, w, h, color) {
    if (!pts || pts.length < 2) return '';
    const max = Math.max.apply(null, pts), min = Math.min.apply(null, pts), rng = (max - min) || 1, step = w / (pts.length - 1);
    const d = pts.map((p, i) => (i ? 'L' : 'M') + (i * step).toFixed(1) + ' ' + (h - ((p - min) / rng) * h).toFixed(1)).join(' ');
    const ex = w.toFixed(1), ey = (h - ((pts[pts.length - 1] - min) / rng) * h).toFixed(1);
    return `<svg width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="display:block"><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${ex}" cy="${ey}" r="2.6" fill="${color}"/></svg>`;
}
// The tile that opened the drawer, so focus can return to it on close.
var uhDrawerOpener = null;
function openDrawer(key) {
    const title = UH_DRAWERS[key];
    if (title == null) return;
    uhDrawerOpener = document.getElementById('uh-tile-' + key) || document.activeElement;
    document.getElementById('uh-drawer-title').textContent = title;
    const body = document.getElementById('uh-drawer-body');
    if (uhDrawer[key]) { body.innerHTML = ''; uhDrawer[key](body); }
    else body.innerHTML = '<p class="uh-stub">This opens the “' + title + '” detail — wired to real data in the next step.</p>';
    const d = document.getElementById('uh-drawer');
    d.hidden = false;
    document.getElementById('uh-scrim').classList.add('open');
    document.body.classList.add('uh-drawer-open');   // lock background scroll
    requestAnimationFrame(() => d.classList.add('open'));
    document.getElementById('uh-drawer-close').focus();
}
function closeDrawer() {
    const d = document.getElementById('uh-drawer');
    if (!d || d.hidden) return;
    d.classList.remove('open');
    document.getElementById('uh-scrim').classList.remove('open');
    document.body.classList.remove('uh-drawer-open');
    setTimeout(() => { d.hidden = true; }, 300);
    // Return focus to the tile that opened it (accessibility).
    if (uhDrawerOpener && typeof uhDrawerOpener.focus === 'function') uhDrawerOpener.focus();
    uhDrawerOpener = null;
}
function setupDrawer() {
    const scrim = document.getElementById('uh-scrim'), close = document.getElementById('uh-drawer-close');
    if (!scrim || scrim.dataset.wired) return;
    scrim.dataset.wired = '1';
    scrim.addEventListener('click', closeDrawer);
    close.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
}

// Head-to-Head (#230) → Matchup + Schedule tiles. Fetches the league's H2H
// payload once, fills both tiles' glances, and registers their drawers:
//  - Matchup: this week's (or latest) matchup, full lineups + win-prob + captain.
//  - Schedule: up-next (in-season) + the full week-by-week schedule; tap a week
//    to expand its detail.
// Both tiles hide when the league doesn't have H2H on (and ?h2h=1 isn't set).
async function hydrateH2H(user, activeYear) {
    const mTile = document.getElementById('uh-tile-matchup');
    const sTile = document.getElementById('uh-tile-schedule');
    const hide = () => { if (mTile) mTile.hidden = true; if (sTile) sTile.hidden = true; };
    if (!user || !user.league || !(user.seasons || []).length || !window.ccH2H) return hide();

    const season = activeYear;

    let enabled = false;
    try {
        const r = await fetch('/scoring-config/' + encodeURIComponent(user.league) + '?season=' + encodeURIComponent(season), { headers: { Accept: 'application/json' } });
        if (r.ok) { const c = await r.json(); enabled = !!(c.engagement && c.engagement.h2hEnabled); }
    } catch (e) { /* preview gate below */ }
    if (!enabled && new URLSearchParams(location.search).get('h2h') !== '1') return hide();

    let data;
    try {
        data = await fetch(`/standings/h2h/${encodeURIComponent(user.league)}/${encodeURIComponent(season)}`, { headers: { Accept: 'application/json' } }).then(r => r.json());
    } catch (e) { return hide(); }
    if (!data || !(data.schedule || []).length) return hide();

    const byId = {};
    (data.managers || []).forEach(m => { byId[m.userId] = m; });
    const uid = String(user._id);
    const mine = [];
    (data.schedule || []).forEach(s => { const g = s.games.find(x => x.aId === uid || x.bId === uid); if (g) mine.push({ week: s.week, final: s.final !== false, upcoming: !!s.upcoming, g }); });
    if (!mine.length) return hide();

    // Win reveal: play the moment once when your latest matchup goes final —
    // own profile only, skipped when a ?win= preview is already forcing it.
    try {
        if (uhOwns(user) && typeof window.ccWinReveal === 'function' && !new URLSearchParams(location.search).get('win')) {
            const finals = mine.filter(x => x.final);
            const latest = finals[finals.length - 1];
            if (latest) {
                const g = latest.g;
                const iAmA = String(g.aId) === uid;
                const res = g.winner === 'tie' ? 'tie' : ((g.winner === 'a') === iAmA ? 'win' : 'loss');
                const oppM = byId[iAmA ? g.bId : g.aId];
                const seenKey = 'cc_winreveal_' + season + '_wk' + latest.week;
                if (window.localStorage.getItem(seenKey) !== '1') {
                    window.localStorage.setItem(seenKey, '1');
                    setTimeout(() => window.ccWinReveal({
                        result: res,
                        oppLabel: (oppM && oppM.name) || 'your opponent',
                        myScore: iAmA ? g.aScore : g.bScore,
                        oppScore: iAmA ? g.bScore : g.aScore,
                        bonus: res === 'win' ? data.winBonus : res === 'tie' ? data.tieBonus : 0
                    }), 700);
                }
            }
        }
    } catch (e) { /* non-fatal — the reveal is a bonus */ }

    const me = byId[uid];
    // On your own profile your side reads "You"; on another manager's profile a
    // name fits better than "You", so label it with their first name.
    const youLabel = uhOwns(user) ? 'You' : (user.firstName || (me && me.name) || 'Manager');

    // H2H record into the hero, right after Total points.
    const statsEl = document.getElementById('uh-hero-stats');
    if (statsEl && me && me.record && !statsEl.querySelector('.uh-hero-rec')) {
        const rec = document.createElement('div');
        rec.className = 'stat uh-hero-rec';
        rec.innerHTML = `<span class="stat-value num">${escapeHtml(me.record)}</span><span class="stat-label">H2H record</span>`;
        const pts = [...statsEl.querySelectorAll('.stat')].find(s => /total points/i.test(s.textContent));
        if (pts && pts.nextSibling) statsEl.insertBefore(rec, pts.nextSibling);
        else statsEl.appendChild(rec);
    }

    const liveWk = (data.currentWeek != null && mine.some(x => x.week === data.currentWeek)) ? data.currentWeek : null;
    // The matchup TILE reads featuredWeek when it's a week you played: over a
    // football weekend the server holds the week that just finished until
    // Monday 07:00 CT, while currentWeek has already moved on to next week's
    // unplayed matchup. liveWk stays on currentWeek — the Schedule tile's
    // "Up next" and the drawer's lead card are about next week, held or not.
    const heldWk = (data.featuredWeek != null && data.featuredWeek !== liveWk
        && mine.some(x => x.week === data.featuredWeek && x.final)) ? data.featuredWeek : null;
    // The payload now carries weeks that haven't been played yet, so "latest"
    // has to mean the last PLAYED week — otherwise a manager sitting out the
    // current week (a bye, on an odd-sized league) would be featured with a
    // matchup that hasn't happened.
    const played = mine.filter(x => !x.upcoming);
    const featuredWk = liveWk != null ? liveWk
        : (played.length ? played[played.length - 1].week : mine[mine.length - 1].week);
    const featured = mine.find(x => x.week === featuredWk);
    const tileWk = heldWk != null ? heldWk : featuredWk;
    const tileMatch = mine.find(x => x.week === tileWk);
    const cardOf = (x, open) => window.ccH2H.matchupCard(x.g, { byId, youId: uid, youLabel, week: x.week, open, sport: data.sport });
    // My-perspective summary of a matchup (for glances).
    const summary = (x) => {
        const g = x.g, iAmA = g.aId === uid;
        const meScore = iAmA ? g.aScore : g.bScore, opScore = iAmA ? g.bScore : g.aScore;
        const opp = byId[iAmA ? g.bId : g.aId];
        const nm = (opp && (opp.franchise || opp.name)) || 'Opponent';
        const res = x.final ? (meScore > opScore ? 'W' : opScore > meScore ? 'L' : 'T') : x.upcoming || !uhLiveNow(g) ? '' : 'LIVE';
        return { meScore, opScore, nm, res };
    };

    // Matchup tile — this week / latest. Rich glance: avatars, scores, win bar.
    if (mTile) mTile.hidden = false;
    const mg = document.getElementById('uh-glance-matchup');
    if (mg && tileMatch) {
        const g = tileMatch.g, iAmA = g.aId === uid;
        const s = summary(tileMatch);
        const oppM = byId[iAmA ? g.bId : g.aId];
        const av = (m) => (window.ccH2H.avatar ? window.ccH2H.avatar(m) : '');
        let youPct = null;
        if (tileMatch.final) youPct = s.res === 'W' ? 100 : s.res === 'L' ? 0 : 50;
        else if (g.winP) youPct = iAmA ? g.winP.a : g.winP.b;
        const wc = s.res === 'W' ? ' win' : '', oc = s.res === 'L' ? ' win' : '';
        // LIVE only while one of the matchup's games is on (#639); a week
        // under way with nothing being played reads "vs", like any other.
        const vsLabel = tileMatch.final ? (s.res === 'T' ? 'T' : 'vs') : s.res === 'LIVE' ? 'LIVE' : 'vs';
        const showScores = !tileMatch.upcoming;
        mg.innerHTML = `<span class="uh-mug">
                <span class="uh-mug-side">${av(me)}<span class="uh-mug-nm">${escapeHtml(youLabel)}</span>${showScores ? `<span class="uh-mug-sc num${wc}">${s.meScore}</span>` : ''}</span>
                <span class="uh-mug-vs">${vsLabel}</span>
                <span class="uh-mug-side r">${showScores ? `<span class="uh-mug-sc num${oc}">${s.opScore}</span>` : ''}<span class="uh-mug-nm">${escapeHtml(s.nm)}</span>${av(oppM)}</span>
            </span>${youPct == null ? '' : uhMiniBar(youPct)}`;
    }
    uhDrawer.matchup = (body) => {
        const lead = `${tileMatch.final === false ? 'This week' : 'Latest'} · Week ${tileMatch.week}${me ? ` · ${escapeHtml(me.record)}` : ''}`;
        body.innerHTML = `<div class="uh-drawer-lead">${lead}</div>` + cardOf(tileMatch, true);
        window.ccH2H.wire(body);
    };

    // Schedule tile — up next (in-season) + full schedule.
    if (sTile) sTile.hidden = false;
    const sg = document.getElementById('uh-glance-schedule');
    if (sg) {
        if (liveWk != null) {
            const s = summary(featured), fg = featured.g, iAmA = fg.aId === uid;
            const pct = fg.winP ? (iAmA ? fg.winP.a : fg.winP.b) : null;
            // The matchup already under way is "Now", not "Up next" (#639).
            sg.innerHTML = `<span class="uh-sched-lbl">${featured.upcoming ? 'Up next' : 'Now'}</span><span class="uh-sched-row"><span class="uh-sched-opp">vs ${escapeHtml(s.nm)}</span>${pct != null ? `<span class="uh-sched-pct">${pct}%</span>` : ''}</span>`;
        } else sg.innerHTML = `<span class="uh-mu-opp">Full schedule</span>${me ? ` <span class="uh-glance-sub">${escapeHtml(me.record)}</span>` : ''}`;
    }
    uhDrawer.schedule = (body) => {
        // Two groups, each in the order you'd read it: what's still to come
        // ascending (next opponent first), what's already happened descending
        // (most recent result first). The live week is the lead card, so it's
        // left out of both; when there is no live week nothing is pulled out.
        const ahead = mine.filter(x => x.upcoming).sort((a, b) => a.week - b.week);
        const behind = mine.filter(x => !x.upcoming && x.week !== liveWk).sort((a, b) => b.week - a.week);
        const lead = liveWk != null ? `<div class="uh-drawer-lead">This week</div>` + cardOf(featured, true) : '';
        const group = (cap, list) => list.length
            ? `<div class="uh-drawer-cap">${cap}</div><div class="uh-h2h-log">${list.map(x => cardOf(x, false)).join('')}</div>` : '';
        body.innerHTML = lead + group('Upcoming · tap a week', ahead) + group('Results · tap a week', behind);
        window.ccH2H.wire(body);
    };
}

// Captain picker (#230): the profile owner sets which rostered team to double
// for the current regular-season week. Behind a hero chip that expands a team
// grid. Only shown for your own profile, and only when the league has opted in
// (or ?captain=1 to preview). Weeks already scored are locked.
// Captain (#230) → Captain tile. Own profile only, and only when the league has
// Captain on (or ?captain=1). Glance shows the current pick; drawer is the team
// picker (set/clear a 2× team for the current open week).
// Kickoff-lock display helpers (Central time, matching the app's schedule).
function uhFmtLock(iso, opts) {
    if (!iso) return '';
    const o = opts || {};
    const d = new Date(iso);
    const day = d.toLocaleDateString('en-US', o.dated
        ? { weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'America/Chicago' }
        : { weekday: 'short', timeZone: 'America/Chicago' });
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
    return `${day} ${time}${o.tz ? ' CT' : ''}`;
}
// A ranked opponent, tiered the way the scoring tiers it: rankValue pays double
// for a top-10 win and single for 11–25. Beating ranked teams is where much of
// the model's value sits, so the pick shouldn't be made blind to it.
function uhRankTag(rank) {
    const n = Number(rank);
    if (!n || n < 1) return '';
    return `<span class="cap-rk${n <= 10 ? ' top10' : ''}">#${n}</span> `;
}
// Basketball only: the quadrant a game would be graded at today, and what
// the team's week pays as Captain if it wins every game. Football's slate
// carries neither, so both render nothing there.
function uhQChip(g) {
    const q = Number(g && g.quadrant);
    if (!(q >= 1 && q <= 4)) return '';
    const tip = g.quadrantRank ? `Q${q}: opponent ranked #${g.quadrantRank} (blended efficiency rank, then NET), adjusted for venue. As of today's ranks.` : `Q${q}, as of today's ranks`;
    return `<span class="cap-q q${q}" title="${escapeHtml(tip)}">Q${q}</span>`;
}
// What the week pays as Captain if every game is won, and — when the league
// has the Q4 loss penalty on — what it costs if every game is lost. The
// penalty is never doubled (#643), so the loss side is the plain −2s.
function uhUpTo(games) {
    const num = (v) => typeof v === 'number' && isFinite(v);
    const wins = (games || []).map(g => g.winValue).filter(num);
    if (!wins.length) return '';
    const r1 = (n) => Math.round(n * 10) / 10;
    const win = r1(wins.reduce((a, b) => a + b, 0));
    const n = wins.length;
    const all = n === 1 ? '' : n === 2 ? 'both ' : 'all ';
    let html = `<span class="cap-up${win ? '' : ' zero'}" title="As Captain, if ${n > 1 ? 'they win every game' : 'they win'} this week">+${win} if ${all}won</span>`;
    const losses = (games || []).map(g => g.lossValue).filter(num);
    if (losses.length) {
        const loss = r1(losses.reduce((a, b) => a + b, 0));
        // "No loss penalty" only when every game's quadrant is known: an
        // opponent not rated yet could still turn out to be a Q4.
        if (loss < 0) html += ` <span class="cap-down" title="Q4 loss penalty, not doubled by the Captain">${String(loss).replace('-', '−')} if ${all}lost</span>`;
        else if (losses.length === (games || []).length) html += ` <span class="cap-up zero">no loss penalty</span>`;
    }
    return html;
}
// Football: what Captaining the team is worth on average this week — the
// chance it wins × what the win pays as Captain (modules/captain-ev.js). One
// game shows its win chance too; a two-game week shows the total only.
function uhExpected(games, expected) {
    if (typeof expected !== 'number' || !isFinite(expected) || !(games || []).length) return '';
    const one = (games || []).length === 1 && typeof games[0].winProb === 'number';
    const pct = one ? Math.round(games[0].winProb * 100) + '% · ' : '';
    return `<span class="cap-ev" title="Chance to win × points as Captain: what this pick adds on average">${pct}≈ +${expected} expected</span>`;
}
// The picker dates its tiles by the same rule the matchup card uses, from the
// same code — h2h-card.js ships in the navbar on every page, so ccH2H is always
// there. Guarded anyway: no helper means no dates, never a thrown picker.
function uhLiveNow(g) {
    return !!(window.ccH2H && window.ccH2H.liveNow && window.ccH2H.liveNow(g));
}
function uhDatingPlan(kickoffs) {
    return (window.ccH2H && window.ccH2H.datingPlan) ? window.ccH2H.datingPlan(kickoffs) : null;
}
function uhNeedsDate(iso, plan) {
    return !!(window.ccH2H && window.ccH2H.needsDate) && window.ccH2H.needsDate(iso, plan);
}
// "NC State", "NC State and LSU", "NC State, LSU and Duke".
function uhAndList(names) {
    const a = (names || []).filter(Boolean);
    if (a.length <= 1) return a[0] || '';
    return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
}
// The day of a game whose tip time is not announced: "Tue · TBD". The day is
// read in EASTERN time because the server sends the start of the game's
// Eastern day (modules/hoops-modes.js), which is 23:00 the night before in
// Central — formatting it in CT would name the wrong day.
function uhTbdDay(iso) {
    const t = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(t)) return 'TBD';
    return new Date(t).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' }) + ' · TBD';
}
function uhTimeLeft(iso) {
    if (!iso) return '';
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return '';
    const d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000), m = Math.floor((ms % 3600000) / 60000);
    return d ? `${d}d ${h}h` : (h ? `${h}h ${m}m` : `${m}m`);
}

// One-time notice for the basketball per-team Captain lock (Dec 2026): the
// rule changed mid-season, so each manager is told once, the first time
// their basketball Captain picker loads. Per device (localStorage), like the
// recap popup's gate; ?captainNotice=1 shows it again for testing. Styled
// with the recap popup's shell (weekly-recap.css, loaded by the navbar).
const CAPTAIN_RULE_NOTICE_KEY = 'cc_notice_captain_per_team_v1';
//
// It also says how the default is chosen and names the manager's own
// default for the week on offer — `state` is GET /users/me/captain's answer,
// `teamById` the roster by id.
function uhCaptainRuleNotice(openPicker, state, teamById) {
    const force = new URLSearchParams(location.search).get('captainNotice') === '1';
    try {
        if (!force && window.localStorage.getItem(CAPTAIN_RULE_NOTICE_KEY) === '1') return false;
        window.localStorage.setItem(CAPTAIN_RULE_NOTICE_KEY, '1');
    } catch (e) { if (!force) return false; }   // no storage: never risk showing it every visit
    if (document.querySelector('.cap-notice')) return false;
    // This manager's default for the next week still open, if any.
    const st = state || {};
    const def = !st.locked && st.defaultTeamId != null ? (teamById || {})[st.defaultTeamId] : null;
    const picked = def && st.teamId != null ? (teamById || {})[st.teamId] : null;
    const defLine = def
        ? `<div class="cap-notice-mine">Your default for <b>Week ${escapeHtml(String(st.week))}</b> right now: <span class="cap-notice-team"><img src="${ccLogo(def.logos)}" alt=""><b>${escapeHtml(def.school)}</b></span>`
            + (picked && picked !== def ? `<span>You’ve picked <b>${escapeHtml(picked.school)}</b>, which replaces it.</span>`
                : picked ? `<span>You’ve picked it too.</span>` : '')
            + `</div>`
        : '';
    const el = document.createElement('div');
    el.className = 'recap-popup-backdrop';
    el.innerHTML = `
        <div class="recap-popup cap-notice" role="dialog" aria-modal="true" aria-labelledby="cap-notice-title">
            <button type="button" class="recap-popup-close" aria-label="Close">&times;</button>
            <div class="cap-notice-kicker">Captain rule change</div>
            <h2 class="cap-notice-title" id="cap-notice-title">Your Captain now locks when <em>it</em> plays</h2>
            <ul class="cap-notice-list">
                <li><b>Before:</b> your Captain locked as soon as <b>any</b> of your teams tipped off.</li>
                <li><b>Now:</b> you can change it until your <b>Captain’s own</b> team tips off.</li>
                <li>You can only switch to a team that <b>hasn’t played yet</b> that week. Teams that have played are greyed out.</li>
                <li>No pick? Your default still goes in at your first tip-off, and you can swap it until that team plays.</li>
                <li><b>How the default is chosen:</b> your team with the best average points per game over the earlier weeks.</li>
            </ul>
            ${defLine}
            <div class="cap-notice-actions">
                <button type="button" class="cap-notice-btn is-primary" data-act="open">Open Captain</button>
                <button type="button" class="cap-notice-btn" data-act="close">Got it</button>
            </div>
        </div>`;
    const prevOverflow = document.body.style.overflow;
    const lastFocused = document.activeElement;
    const close = () => {
        document.removeEventListener('keydown', onKey);
        document.body.style.overflow = prevOverflow;
        el.remove();
        if (lastFocused && lastFocused.focus) { try { lastFocused.focus(); } catch (e) { /* gone */ } }
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    el.addEventListener('click', (e) => {
        if (e.target === el || e.target.closest('.recap-popup-close') || e.target.closest('[data-act="close"]')) return close();
        if (e.target.closest('[data-act="open"]')) { close(); if (openPicker) openPicker(); }
    });
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    document.body.appendChild(el);
    void el.offsetWidth;   // reflow so the entrance transition runs
    el.classList.add('is-in');
    const primary = el.querySelector('[data-act="open"]');
    if (primary) primary.focus();
    return true;
}

async function hydrateCaptain(user, activeYear) {
    const tile = document.getElementById('uh-tile-captain');
    const hide = () => { if (tile) tile.hidden = true; };
    if (!user || !user.league || !(user.seasons || []).length) return hide();
    if (String(currentUserId()) !== String(user._id)) return hide();   // own profile only

    const preview = new URLSearchParams(location.search).get('captain') === '1';
    let enabled = false;
    try {
        const r = await fetch('/scoring-config/' + encodeURIComponent(user.league) + '?season=' + encodeURIComponent(activeYear), { headers: { Accept: 'application/json' } });
        if (r.ok) { const c = await r.json(); enabled = !!(c.engagement && c.engagement.captainEnabled); }
    } catch (e) { /* fall through to preview gate */ }
    if (!enabled && !preview) return hide();

    // The server owns the lock rule: which regular week is in focus, when it
    // locks (the manager's own first kickoff), the current pick, and whether it's
    // already locked. No focus week (season over / no schedule) → nothing to show.
    let state;
    try {
        const r = await fetch('/users/me/captain?season=' + encodeURIComponent(activeYear), { headers: { Accept: 'application/json' } });
        if (!r.ok) return hide();
        state = await r.json();
    } catch (e) { return hide(); }
    if (!state || state.week == null) return hide();

    const season = uhSeasonFor(user, activeYear);
    const teamById = {};
    (season.teams || []).forEach(t => { teamById[t.id] = t; });
    if (!(season.teams || []).length) return hide();
    if (tile) tile.hidden = false;

    // Everything below is read off `state`, and basketball re-reads `state`
    // after every pick (the lock follows the Captain), so it is derived again
    // each time rather than computed once.
    let slateBy, playedBy, evBy, datePlan, lockMs, hoops, lockNames, verb, lockWho, lockTbd, lockClause;
    const derive = () => {
        slateBy = {};
        playedBy = {};
        evBy = {};
        (state.slate || []).forEach(x => { slateBy[x.teamId] = x.games || []; playedBy[x.teamId] = !!x.played; evBy[x.teamId] = x.expected; });
        // API week 1 folds in the opening weekend, so a manager can hold a team that
        // plays a full week before the rest — and then "Sat 2:30 PM" names two
        // different Saturdays. Date the times when this week's slate straddles more
        // than one weekend, the same rule the matchup card uses.
        datePlan = uhDatingPlan((state.slate || []).flatMap(x => (x.games || []).map(gm => gm.kickoff)));
        // Which team actually closes the pick. Football's lock is the manager's
        // EARLIEST kickoff, which on an opening-weekend roster is rarely the team
        // they were looking at — so name it rather than leaving "your first team"
        // to be guessed from a grid where every tile reads the same time.
        lockMs = state.lockAt ? Date.parse(state.lockAt) : NaN;
        // Basketball names the locking team itself — the Captain, since the
        // per-team lock — and most of its tip-offs are TBD, so there is no
        // kickoff on the slate for the lock to be matched against.
        hoops = state.sport === 'basketball';
        lockNames = (Array.isArray(state.lockTeamIds)
            ? state.lockTeamIds.map(id => (teamById[id] || {}).school)
            : (state.slate || [])
                .filter(x => (x.games || []).some(gm => Date.parse(gm.kickoff) === lockMs))
                .map(x => (teamById[x.teamId] || {}).school))
            .filter(Boolean);
        verb = hoops ? ['tips', 'tip'] : ['kicks', 'kick'];
        lockWho = lockNames.length
            ? `<b>${escapeHtml(uhAndList(lockNames))}</b> ${lockNames.length === 1 ? verb[0] : verb[1]} off`
            : `your first team ${verb[0]} off`;
        // A basketball lock set by TBD tip-offs (no locking team has a firm
        // kickoff at the lock instant) is the start of their Eastern game day,
        // not a tip — "11:00 PM Sunday when West Virginia tips off" read as wrong
        // for a game played Monday. Say what the time actually is.
        lockTbd = hoops && lockNames.length && Array.isArray(state.lockTeamIds)
            && !state.lockTeamIds.some(id => (slateBy[id] || []).some(gm => gm.kickoff && Date.parse(gm.kickoff) === lockMs));
        lockClause = lockTbd
            ? `, midnight ET on game day for <b>${escapeHtml(uhAndList(lockNames))}</b> (tip time${lockNames.length === 1 ? '' : 's'} TBD)`
            : ` when ${lockWho}`;
    };
    derive();
    // Basketball: re-read the state for a week (the lock moves with the
    // Captain, and two weeks can be open at once) and redraw.
    let lastContainer = null;
    const reload = async (week) => {
        try {
            const r = await fetch('/users/me/captain?season=' + encodeURIComponent(activeYear)
                + (week != null ? '&week=' + encodeURIComponent(week) : ''), { headers: { Accept: 'application/json' } });
            if (!r.ok) return false;
            const next = await r.json();
            if (!next || next.week == null) return false;
            state = next;
        } catch (e) { return false; }
        derive();
        // The tile's glance is the week that closes first, not whichever
        // tab is showing.
        const offered = Array.isArray(state.openWeeks) ? state.openWeeks : [];
        if (!offered.length || Number(state.week) === Number(offered[0])) setGlance();
        // The whole drawer, so the analytics under the grid are kept — and
        // only if it is still the Captain drawer: every drawer shares one
        // body, and the manager may have opened another during the re-read.
        const title = document.getElementById('uh-drawer-title');
        const drawer = document.getElementById('uh-drawer');
        const elsewhere = drawer && (drawer.hidden || (title && title.textContent !== UH_DRAWERS.captain));
        if (lastContainer && !elsewhere) uhDrawer.captain(lastContainer);
        return true;
    };

    const g = document.getElementById('uh-glance-captain');
    const setGlance = () => {
        if (!g) return;
        const t = state.teamId != null ? teamById[state.teamId] : null;
        const lead = t
            // A span, not a link: the whole tile opens the picker (#637), and
            // a team-page link here sent people changing their pick elsewhere.
            ? `<span class="uh-cap-glance"><img src="${ccLogo(t.logos)}" alt=""> ${escapeHtml(t.school)} <span class="uh-cap-2x">2×</span></span>`
            : `<span class="captain-unset">${state.locked ? 'No pick · Wk ' + state.week : 'Set for Wk ' + state.week}</span>`;
        let sub;
        if (state.locked) sub = 'Locked for this week';
        else if (state.lockAt) sub = `Locks ${uhFmtLock(state.lockAt, { tz: true, dated: uhNeedsDate(state.lockAt, datePlan) })}${uhTimeLeft(state.lockAt) ? ' · ' + uhTimeLeft(state.lockAt) + ' left' : ''}`;
        else sub = 'Doubles this week’s wins';
        g.innerHTML = lead + `<span class="uh-cap-sub">${sub}</span>`;
    };
    // A team's slate for the focus week, drawn under its name in the picker.
    // More than one game gets an "N games" chip: the captain doubles every
    // one of them, which a grid of bare logos gives no way to see.
    const tileBody = (t) => {
        const games = slateBy[t.id] || [];
        const badge = (games.length > 1 ? `<span class="cap-2g">${games.length} games</span>` : '')
            // The highest expected value on the roster — only when it is worth something.
            + (state.bestTeamId != null && Number(state.bestTeamId) === Number(t.id) && evBy[t.id] > 0 ? `<span class="cap-best">Best bet</span>` : '');
        const pay = uhUpTo(games) + (uhExpected(games, evBy[t.id]) ? ' ' + uhExpected(games, evBy[t.id]) : '');
        const lines = games.length
            ? games.map(g => `<span class="cap-tg">${uhQChip(g)}${escapeHtml(g.ha)} ${uhRankTag(g.oppRank)}${escapeHtml(g.opp)}${g.kickoff ? ' · ' + escapeHtml(uhFmtLock(g.kickoff, { dated: uhNeedsDate(g.kickoff, datePlan) })) : ' · ' + uhTbdDay(g.day)}</span>`).join('')
            : `<span class="cap-tg">No game this week</span>`;
        return `<img src="${ccLogo(t.logos)}" alt="">
            <span class="cap-tid"><span class="cap-tnm"><span class="cap-nm">${escapeHtml(t.school)}</span>${badge}</span>${pay ? `<span class="cap-pay">${pay}</span>` : ''}${lines}</span>`;
    };
    // Basketball: the week already being played, once the picker has moved on
    // to the next one (weeks run back to back, so a locked week cannot hold
    // the picker the way football's does).
    const currentLine = () => {
        const c = state.current;
        if (!c) return '';
        const id = c.teamId != null ? c.teamId : c.autoTeamId;
        const t = id != null ? teamById[id] : null;
        return `<span class="cap-lock cap-prev">Week ${c.week} locked · `
            + (t ? `${escapeHtml(t.school)} 2×${c.teamId == null ? ' (default)' : ''}` : 'no Captain')
            + `</span>`;
    };
    // Basketball's header: one card naming this week's Captain — the pick,
    // or the default — and when it locks, instead of three lines of prose.
    const statusCard = () => {
        const capId = state.teamId != null ? state.teamId : state.autoTeamId;
        const capT = capId != null ? teamById[capId] : null;
        const parts = [];
        if (state.lockAt) {
            parts.push(`Locks ${uhFmtLock(state.lockAt, { dated: uhNeedsDate(state.lockAt, datePlan) })} CT`);
            if (lockTbd) parts.push('midnight ET, tip time TBD');
            // The lock is the Captain's own tip — unless it has no game this
            // week, when it is the first team's: say whose.
            const byCaptain = Array.isArray(state.lockTeamIds) && state.lockTeamIds.map(Number).includes(Number(capId));
            if (!byCaptain && lockNames.length) parts.push(`when ${escapeHtml(uhAndList(lockNames))} ${lockNames.length === 1 ? verb[0] : verb[1]} off`);
            const left = uhTimeLeft(state.lockAt);
            if (left) parts.push(left + ' left');
        }
        return `<div class="cap-status">`
            + (capT ? `<img src="${ccLogo(capT.logos)}" alt="">` : '')
            + `<div class="cap-status-txt">`
            + `<div class="cap-status-k">Week ${state.week} Captain${capT && state.teamId == null ? ' · default' : ''}</div>`
            + `<div class="cap-status-nm">${capT ? escapeHtml(capT.school) : 'None yet'}</div>`
            + (parts.length ? `<div class="cap-status-sub">${parts.join(' · ')}</div>` : '')
            + `</div></div>`;
    };
    // Basketball: two weeks can be open at once — this week's, while its
    // Captain has yet to play, and next week's.
    const weekTabs = () => {
        const open = Array.isArray(state.openWeeks) ? state.openWeeks : [];
        if (!hoops || open.length < 2) return '';
        return `<div class="cap-weeks">${open.map(w => `<button type="button" class="cap-week${Number(w) === Number(state.week) ? ' is-on' : ''}" data-week="${w}" aria-pressed="${Number(w) === Number(state.week)}">Week ${w}</button>`).join('')}</div>`;
    };
    const paint = (container) => {
        lastContainer = container;
        if (state.locked) {
            const t = state.teamId != null ? teamById[state.teamId] : null;
            // Basketball names its default (frozen at the reminder or the
            // lock); football's state carries none and reads as before.
            const auto = state.autoTeamId != null ? teamById[state.autoTeamId] : null;
            container.innerHTML = `<p class="captain-note">Locked for Week ${state.week}. `
                + (t ? `<b>${escapeHtml(t.school)}</b> is your 2×.`
                    : auto ? `No pick, so <b>${escapeHtml(auto.school)}</b> doubles by default.`
                    : `No captain was set (your best team auto-doubles).`)
                + `</p>`
                + `<div class="captain-grid">${(season.teams || []).map(tm => `
                    <div class="captain-team is-locked${Number(state.teamId) === Number(tm.id) ? ' is-captain' : ''}">${tileBody(tm)}</div>`).join('')}</div>`;
            return;
        }
        const lockLine = state.lockAt
            ? `<span class="cap-lock">Locks ${uhFmtLock(state.lockAt, { dated: uhNeedsDate(state.lockAt, datePlan) })} CT${lockClause}${uhTimeLeft(state.lockAt) ? ' · ' + uhTimeLeft(state.lockAt) + ' left' : ''}</span>`
            : `<span class="cap-lock">Locks when your first team ${verb[0]} off</span>`;
        // The default this week, worded as the lock reminder words it.
        const autoT = state.teamId == null && state.autoTeamId != null ? teamById[state.autoTeamId] : null;
        const autoLine = autoT ? `<span class="cap-lock">No Captain picked for Week ${state.week} yet, so <b>${escapeHtml(autoT.school)}</b> goes in by default</span>` : '';
        // Once the first team has tipped off (basketball), the default is
        // set: the Captain can move to a team still to play, not be cleared.
        const how = hoops && state.started
            ? 'Tap a team that hasn’t played yet to make it your Captain. It saves right away.'
            : hoops ? 'Tap a team to make it your Captain. It saves right away; tap it again to clear.'
            : 'Tap a team to make it your Captain. It saves right away. Tap it again to clear.';
        const header = hoops
            ? `${weekTabs()}<p class="captain-note">Pick your <b>2×</b> for Week ${state.week}</p>${statusCard()}${currentLine()}<span class="cap-lock cap-how">${how}</span>`
            : `${weekTabs()}<p class="captain-note">Pick your <b>2×</b> for Week ${state.week}.</p><span class="cap-lock cap-how">${how}</span>${currentLine()}${autoLine}${lockLine}`;
        container.innerHTML = `${header}
            <div class="captain-grid">${(season.teams || []).map(t => {
                // A team that has already played this week can't be taken.
                const played = hoops && playedBy[t.id];
                return `
                <button type="button" class="captain-team${Number(state.teamId) === Number(t.id) ? ' is-captain' : ''}${played ? ' is-played' : ''}" data-team="${t.id}" aria-pressed="${Number(state.teamId) === Number(t.id)}"${played ? ' disabled' : ''}>${tileBody(t)}${played ? '<span class="cap-played">Played</span>' : ''}</button>`;
            }).join('')}</div>`;
        container.querySelectorAll('.cap-week').forEach(btn => btn.addEventListener('click', () => {
            const w = Number(btn.getAttribute('data-week'));
            if (w !== Number(state.week)) reload(w);
        }));
        container.querySelectorAll('.captain-team').forEach(btn => btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            const teamId = Number(btn.getAttribute('data-team'));
            const next = Number(state.teamId) === teamId ? null : teamId;   // click current to clear
            if (next == null && hoops && state.started) {
                if (window.ccToast) ccToast.error('Your first team has tipped off — pick another team instead.');
                return;
            }
            try {
                const res = await fetch('/users/me/captain', {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ season: state.season, week: state.week, teamId: next })
                });
                const data = await res.json();
                if (res.status === 409 && hoops) {
                    // The Captain, or the team tapped, tipped off between
                    // load and click: the server's state says which.
                    if (window.ccToast) ccToast.error(data.message || 'Captain is locked for this week.');
                    await reload(state.week);
                    return;
                }
                if (res.status === 409) {
                    // Kicked off between load and click — re-sync to the locked state.
                    state.locked = true;
                    setGlance(); paint(container);
                    if (window.ccToast) ccToast.error(data.message || 'Captain is locked for this week.');
                    return;
                }
                if (!res.ok) throw new Error(data.message || 'Could not set captain');
                if (hoops) {
                    // The lock follows the Captain: read it back. If the
                    // re-read fails, still show the pick that was saved.
                    if (window.ccToast) ccToast.success(next ? `Captain set: ${teamById[next].school}` : 'Captain cleared');
                    if (await reload(state.week) === false) {
                        state.teamId = next;
                        if (next != null) state.autoTeamId = null;
                        setGlance(); paint(container);
                    }
                    return;
                }
                state.teamId = next;
                // Football's state names the default even while a pick is
                // set, so clearing the pick shows it again (every line that
                // names it checks teamId first).
                setGlance(); paint(container);
                if (window.ccToast) ccToast.success(next ? `Captain set: ${teamById[next].school}` : 'Captain cleared');
            } catch (e) { if (window.ccToast) ccToast.error(e.message); }
        }));
    };

    // Captain analytics: hit rate, bonus earned, points left on the table.
    // Only renders once at least one scored week has captain data.
    function captainAnalytics() {
        const weeks = (season.weeklyScore || []).filter(w =>
            w.season !== 'postseason' && w.captainTeamId != null && (w.scoreByTeam || []).length);
        if (!weeks.length) return '';

        let optimal = 0, earned = 0, hits = 0, streak = 0, streakType = null;
        let bestWeek = null;
        weeks.forEach(w => {
            const bonus = w.captainBonus || 0;
            earned += bonus;
            // Optimal: the team that would have earned the most captain bonus
            const mult = 2;  // captainMultiplier — already baked into bonus as base*(mult-1)
            let bestBase = 0;
            // noModes rows (basketball conference tournaments) were never
            // eligible to be doubled, so they are not part of the optimum.
            (w.scoreByTeam || []).filter(st => !st.noModes).forEach(st => {
                const teamBase = (w.scoreByTeam || [])
                    .filter(s => !s.noModes && Number(s.teamId) === Number(st.teamId))
                    .reduce((sum, s) => sum + Math.max(0, s.score || 0), 0);   // a penalty is not doubled
                if (teamBase > bestBase) bestBase = teamBase;
            });
            const optBonus = Math.round(bestBase * (mult - 1) * 10) / 10;
            optimal += optBonus;
            const wasOptimal = bonus >= optBonus - 0.01;
            if (wasOptimal) hits++;
            if (bestWeek == null || bonus > bestWeek.bonus) bestWeek = { week: w.week, bonus, teamId: w.captainTeamId };
            // Streak tracking (most recent first → iterate in order, track from end)
            if (streakType === null) { streakType = wasOptimal; streak = 1; }
            else if (wasOptimal === streakType) streak++;
            else streakType = 'done';  // break
        });

        const left = Math.round((optimal - earned) * 10) / 10;
        const t = bestWeek && teamById[bestWeek.teamId];
        let html = '<div class="cap-analytics">';
        html += '<div class="cap-analytics-hd">Captain performance</div>';
        html += '<div class="uh-drawer-stats">';
        html += statTile(`${hits}/${weeks.length}`, 'Optimal picks');
        html += statTile(`+${earned}`, 'Bonus earned');
        if (left > 0) html += statTile(`${left}`, 'Left on table');
        if (t && bestWeek) html += statTile(
            `<a href="/team?team=${t.id}" style="color:inherit;text-decoration:none"><img src="${ccLogo(t.logos)}" alt=""> +${bestWeek.bonus}</a>`,
            `Best pick · Wk ${bestWeek.week}`);
        html += '</div></div>';
        return html;
    }

    setGlance();
    uhDrawer.captain = (body) => { paint(body); body.insertAdjacentHTML('beforeend', captainAnalytics()); };

    // Deep link from the Captain lock push notification (#/captain). Opened here
    // rather than with the other tiles because the drawer cannot paint until this
    // function has the week, the lock and the slate — a tap that landed while the
    // fetches were still in flight used to open an empty drawer.
    if (location.hash === '#captain') openDrawer('captain');
    // The per-team lock is basketball's: tell each manager once (not over a
    // picker they arrived at from the lock reminder — they're mid-task).
    else if (state.sport === 'basketball') uhCaptainRuleNotice(() => openDrawer('captain'), state, teamById);
}

// Weekly Recap (#212) → Your Week tile. Glance shows the latest week's narrative;
// drawer mounts the full "Your Week" card (week selector + story) via ccRecap.
async function hydrateRecap(user, activeYear) {
    const tile = document.getElementById('uh-tile-recap');
    const hide = () => { if (tile) tile.hidden = true; };
    if (!window.ccRecap || !user || !user.league || !(user.seasons || []).length) return hide();
    // The weekly recap is a personal, second-person "Your Week" story — it isn't
    // meaningful (or correctly voiced) for someone else's profile, so hide it.
    if (!uhOwns(user)) return hide();

    try {
        const data = await window.ccRecap.fetchRecap(user.league, activeYear, user._id);
        if (!data || !(data.recaps || []).length) return hide();
        if (tile) tile.hidden = false;

        const latest = data.recaps[data.recaps.length - 1];
        const g = document.getElementById('uh-glance-recap');
        if (g && latest) {
            const place = latest.rank != null ? ` · ${escapeHtml(ordinal(latest.rank))} ${window.ccRecap.movement(latest.rankDelta)}` : '';
            g.innerHTML = latest.narrative ? escapeHtml(latest.narrative) : `${escapeHtml(latest.label)}${place}`;
        }
        // The Regular Season Recap (once the CFP field is set) and the
        // whole-season Season Recap (once there is a national champion): a
        // way back to each story after its one-time popup. Fetched alongside,
        // never awaited here: the drawer must be wired the moment the tile
        // shows, and the buttons join an open drawer whenever answers arrive.
        // The full Season Recap's button sits on top.
        const stories = [
            { kind: 'full', label: 'Season Recap ▶', data: null, show: (d) => window.ccRecap.showFullSeasonPopup(d) },
            { kind: 'regular', label: 'Regular Season Recap ▶', data: null, show: (d) => window.ccRecap.showSeasonPopup(d) }
        ];
        let drawerBody = null;
        const addReplay = () => {
            // The drawer body is shared by every tile: only add to it while it
            // still holds this recap card (mountInline's [recap-body]).
            if (!drawerBody || !drawerBody.querySelector('[recap-body]')) return;
            stories.forEach(st => {
                if (!st.data || !st.data.ready || drawerBody.querySelector(`.recap-season-replay[data-kind="${st.kind}"]`)) return;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'recap-season-replay';
                btn.dataset.kind = st.kind;
                btn.textContent = st.label;
                btn.addEventListener('click', () => st.show(st.data));
                // Full first in the body; Regular right after it when present.
                const full = drawerBody.querySelector('.recap-season-replay[data-kind="full"]');
                const at = (st.kind === 'regular' && full) ? full.nextSibling : drawerBody.firstChild;
                drawerBody.insertBefore(btn, at);
            });
        };
        uhDrawer.recap = (body) => {
            window.ccRecap.mountInline(body, data);
            drawerBody = body;
            addReplay();
        };
        window.ccRecap.fetchFullSeasonRecap(user.league, activeYear, user._id)
            .then(d => { stories[0].data = d; addReplay(); })
            .catch(() => { /* no replay button; the weekly card is unaffected */ });
        window.ccRecap.fetchSeasonRecap(user.league, activeYear, user._id)
            .then(d => { stories[1].data = d; addReplay(); })
            .catch(() => { /* no replay button; the weekly card is unaffected */ });

        // Deep link from the "recap is ready" push (#recap), the same way the
        // Captain tile handles #captain — opened here rather than with the other
        // tiles because the drawer cannot mount until this data has arrived.
        if (location.hash === '#recap') openDrawer('recap');
    } catch (e) {
        console.error('weekly recap failed:', e);
        hide();
    }
}

async function hydrateBetting(user, activeYear) {
    const tile = document.getElementById('uh-tile-betting');
    if (!tile || !window.IS_BETTING_MEMBER) return;
    if (!uhOwns(user)) { tile.hidden = true; return; }
    try {
        const res = await fetch('/betting/list?season=' + activeYear, { headers: { Accept: 'application/json' } });
        if (!res.ok) return;
        const parlays = await res.json();
        if (!parlays || !parlays.length) return;
        const uid = String(currentUserId());
        const pending = parlays.filter(p => p.status === 'pending').sort((a, b) => a.week - b.week);
        const filled = pending.find(p => (p.legs || []).some(l => String(l.contributor) === uid && l.selection));
        const unfilled = pending.find(p => (p.legs || []).some(l => String(l.contributor) === uid && !l.selection));
        const target = filled || unfilled || pending[0];
        if (!target) return;
        const myLeg = (target.legs || []).find(l => String(l.contributor) === uid);
        const g = document.getElementById('uh-glance-betting');
        if (g) {
            if (myLeg && myLeg.selection) {
                let logoHtml = '';
                if (myLeg.gameId) {
                    try {
                        const gr = await fetch('/betting/games/' + activeYear + '/' + target.week, { headers: { Accept: 'application/json' } });
                        if (gr.ok) {
                            const games = await gr.json();
                            const game = games.find(gm => gm.id === myLeg.gameId);
                            if (game) {
                                const sel = (myLeg.selection || '').toLowerCase();
                                const isHome = sel.includes(game.homeTeam.toLowerCase())
                                    || (game.homeAbbr && sel.includes(game.homeAbbr.toLowerCase()));
                                const logos = isHome ? game.homeLogos : game.awayLogos;
                                const src = typeof ccLogo === 'function' ? ccLogo(logos) : (logos && logos[0] || '');
                                if (src) {
                                    var teamId = isHome ? game.homeId : game.awayId;
                                    logoHtml = '<a href="/team?team=' + teamId + '" style="color:inherit;text-decoration:none"><img src="' + src + '" alt="" style="height:18px;width:18px;vertical-align:middle;margin-right:4px;">' + escapeHtml(myLeg.selection) + '</a>';
                                }
                            }
                        }
                    } catch (_) {}
                }
                g.innerHTML = 'Wk ' + target.week + ' · ' + (logoHtml || escapeHtml(myLeg.selection));
            } else {
                g.textContent = 'Wk ' + target.week + ' · Pick your leg';
            }
        }
    } catch (e) { /* non-fatal */ }
}

// The draft grade is the roster as drafted: full season, base scoring only
// (basketball's inputs are frozen at the last pick; football's are live unless
// a MarketSnapshot is pinned — routes/draft.js). Standings → Projected Finish
// is a different number on purpose: banked plus the remaining schedule on
// today's inputs, plus Captain and H2H projected forward (routes/standings.js
// projectionRows). One line says why the two differ. '' when there is no live
// number to quote.
//
// `modes` comes from the league's engagement settings, not from expCaptain /
// expH2H: projectedFinal includes banked points that already carry past
// bonuses, so a forward term of 0 late in a season does not mean no bonuses.
function uhDraftLiveLine(row, own, modes) {
    if (!row || row.projectedFinal == null) return '';
    const adds = (modes && modes.length) ? ' with ' + modes.join(' and ') + ' bonuses' : '';
    return uhPoss(own, true) + ' full projection is ' + row.projectedFinal + adds
        + ', updated as games are played';
}

// The bonus modes a league has on for a season, in words.
function uhModeNames(eng) {
    const out = [];
    if (eng && eng.captainEnabled) out.push('Captain');
    if (eng && eng.h2hEnabled) out.push('head-to-head');
    return out;
}

async function uhEngagement(league, season) {
    try {
        const r = await fetch('/scoring-config/' + encodeURIComponent(league) + '?season=' + encodeURIComponent(season), { headers: { Accept: 'application/json' } });
        if (r.ok) { const c = await r.json(); return (c && c.engagement) || null; }
    } catch (e) { /* no modes known: name none */ }
    return null;
}

async function hydrateDraftLive(user, season, own, modes) {
    const el = document.getElementById('uh-draft-live');
    if (!el) return;
    try {
        const res = await fetch('/standings/projections/' + encodeURIComponent(user.league) + '/' + encodeURIComponent(season), {
            headers: { 'Accept': 'application/json' }
        });
        if (!res.ok) return;
        const data = await res.json();
        const row = ((data && data.managers) || []).find(m => String(m.userId) === String(user._id));
        const line = uhDraftLiveLine(row, own, modes);
        if (!line) return;
        el.textContent = line;
        el.hidden = false;
    } catch (e) { /* no live number: the line stays hidden */ }
}

// opts.live: also quote the live Projected Finish number. Off for a past
// season, which has no remaining schedule to project.
async function hydrateDraft(user, activeYear, opts) {
    const live = !opts || opts.live !== false;
    const tile = document.getElementById('uh-tile-draft');
    const hide = () => { if (tile) tile.hidden = true; };
    if (!user || !user.league || !(user.seasons || []).length) return hide();
    const season = activeYear;
    try {
        const [res, eng] = await Promise.all([
            fetch('/draft/grades/' + encodeURIComponent(user.league) + '/' + encodeURIComponent(season), {
                headers: { 'Accept': 'application/json' }
            }),
            uhEngagement(user.league, season)
        ]);
        const data = await res.json();
        const mine = (data.managers || []).find(m => String(m.userId) === String(user._id));
        if (!mine) return hide();   // didn't draft that season
        const modes = uhModeNames(eng);
        if (tile) tile.hidden = false;

        const own = uhOwns(user);
        const tier = (mine.grade || '').charAt(0).toLowerCase();
        // projWins is the AVERAGE projected wins of the drafted teams, not a
        // total (draft-grades computeGrades), and the count is expected teams
        // in the field (draftGrades.js words it for both surfaces).
        const g = document.getElementById('uh-glance-draft');
        if (g) g.innerHTML = `<span class="uh-draft-g"><span class="uh-grade gg-tier-${tier}">${escapeHtml(mine.grade)}</span><span class="uh-draft-stats">`
            + `<span class="uh-ds"><b class="num">${mine.projPoints}</b>pts from ${uhPoss(own)} draft</span>`
            + `<span class="uh-ds"><b class="num">${mine.projWins}</b>avg wins per team</span>`
            + (typeof draftGradeFieldCount === 'function'
                ? `<span class="uh-ds"><b class="num">${escapeHtml(draftGradeFieldCount(mine).value)}</b>${draftGradeFieldCount(mine).label}</span>`
                : '')
            + `</span></span>`
            + `<span class="uh-draft-live" id="uh-draft-live" hidden></span>`;
        if (live) hydrateDraftLive(user, season, own, modes);

        uhDrawer.draft = (body) => {
            if (typeof renderDraftGradeCard === 'function') {
                // No currentUserId passed → no "you" tag / red highlight. This
                // hydrator also renders other managers' grades (not just your
                // own), so the note stays league-neutral rather than "your".
                const leagueRef = uhOwns(user) ? 'your league’s scoring' : 'this league’s scoring';
                // What the projection reads differs by sport (SP+ and CFP odds
                // are football's; basketball's are Torvik and the NCAA ladder).
                const inputs = data.sport === 'basketball'
                    ? 'schedule + Torvik preseason ratings + NCAA tournament odds'
                    : 'schedule + SP+ win odds + market CFP odds';
                renderDraftGradeCard(body, mine, {
                    note: season + ' preseason grade — projected fantasy points in ' + leagueRef + ' (' + inputs + ')' + (modes.length ? ', before ' + modes.join(' and ') + ' bonuses' : '') + '. Graded against fixed bands for this league, not against the other rosters.'
                });
            }
        };
    } catch (e) {
        console.error('draft grade failed:', e);
        hide();
    }
}

// The Games week follows the league calendar, so the tile that calls itself
// "this week's games" shows the week the rest of the app is on. It falls back to
// the latest played week when the calendar can't be reached, so the dropdown
// never shows the literal "Week X" placeholder (and displaySchedule never reads
// a null weekCode) on a fresh visit.
//
// A week the viewer actually picked is left alone. This used to write `week`
// unconditionally, and Standings reads that key as "the user chose this" — so a
// single visit here froze the picker on whatever week it first landed on, for
// the rest of the season. See the pinning note in public/current-week.js.
async function ensureWeekSelected(data) {
    if (window.ccCurrentWeek) {
        const synced = await window.ccCurrentWeek.sync(uhActiveYear);
        if (synced) {
            weekCode = synced;
            const sel = document.querySelector('[rivalry-week]');
            if (sel) sel.value = synced;
            return;
        }
    }
    if (window.localStorage.getItem('weekCode') && window.localStorage.getItem('week')) return;
    const weekly = uhSeasonFor(data, uhActiveYear).weeklyScore || [];
    let maxWeek = 0, hasPost = false;
    weekly.forEach(w => {
        if (w.season === 'postseason' || w.week > 16) hasPost = true;
        else if (w.week > maxWeek) maxWeek = w.week;
    });
    let code = 'week-1', label = 'Week 1';
    if (hasPost) { code = 'week-17'; label = 'Postseason'; }
    else if (maxWeek > 0) { code = 'week-' + maxWeek; label = 'Week ' + maxWeek; }
    window.localStorage.setItem('weekCode', code);
    window.localStorage.setItem('week', label);
    weekCode = code;
    var _rwSel = document.querySelector('[rivalry-week]');
    if (_rwSel) _rwSel.value = code;
}
// ---------- Profile hero ----------

function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function initials(data) {
    return (((data.firstName || '')[0] || '') + ((data.lastName || '')[0] || '')).toUpperCase();
}

// Stable color for the initials avatar: the user's stored color if any, else a
// hue hashed from their name so each manager gets a consistent shade.
function colorFor(data) {
    if (data.color) return data.color;
    const s = (data.firstName || '') + (data.lastName || '');
    let h = 0;
    for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `hsl(${h % 360}, 45%, 45%)`;
}

// Deliver the avatar as a face-centered 256px square (Cloudinary transformation
// inserted into the stored delivery URL).
function cloudinaryAvatar(url) {
    if (typeof url === 'string' && url.indexOf('/upload/') !== -1) {
        return url.replace('/upload/', '/upload/c_fill,g_face,w_256,h_256,q_auto,f_auto/');
    }
    return url;
}

// Larger, UNcropped delivery for the click-to-enlarge overlay: fit the whole
// photo within 720px (c_limit never upscales past the original) so the manager
// sees the full picture, not the tight face crop used inline.
function cloudinaryAvatarLarge(url) {
    if (typeof url === 'string' && url.indexOf('/upload/') !== -1) {
        return url.replace('/upload/', '/upload/c_limit,w_720,h_720,q_auto,f_auto/');
    }
    return url;
}

function renderAvatar(el, data) {
    if (!el) return;
    el.innerHTML = '';
    if (data.avatarUrl) {
        const img = document.createElement('img');
        img.src = cloudinaryAvatar(data.avatarUrl);
        img.alt = '';
        el.style.background = 'transparent';
        el.appendChild(img);
        // Only the profile hero photo is click/tap-to-enlarge.
        if (el.id === 'uh-hero-av') makeAvatarZoomable(el, data);
    } else {
        el.textContent = initials(data) || '?';
        el.style.background = colorFor(data);
        if (el.id === 'uh-hero-av') clearAvatarZoomable(el);
    }
}

// ---------- Click/tap-to-enlarge for the profile hero avatar ----------

// A lightweight image lightbox, built once and reused. Mirrors the edit
// modal's conventions: full-screen blurred backdrop, click-outside + Escape to
// close. Clicking the photo itself does nothing so it can be inspected.
let avatarZoomEls = null;
function ensureAvatarZoom() {
    if (avatarZoomEls) return avatarZoomEls;
    const backdrop = document.createElement('div');
    backdrop.className = 'avatar-zoom-backdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Profile photo');

    const img = document.createElement('img');
    img.className = 'avatar-zoom-img';
    img.alt = '';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'avatar-zoom-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = '&times;';

    backdrop.appendChild(img);
    backdrop.appendChild(closeBtn);
    document.body.appendChild(backdrop);

    const close = () => { backdrop.hidden = true; document.body.style.overflow = ''; };
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop || e.target === closeBtn) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !backdrop.hidden) close(); });

    avatarZoomEls = { backdrop, img };
    return avatarZoomEls;
}
function openAvatarZoom(url, alt) {
    const { backdrop, img } = ensureAvatarZoom();
    img.src = url;
    img.alt = alt || '';
    backdrop.hidden = false;
    document.body.style.overflow = 'hidden';   // freeze background scroll while open
}

// Make the hero avatar an accessible, tap-to-enlarge control. Uses onclick/
// onkeydown (not addEventListener) so re-rendering the hero replaces the
// handler instead of stacking duplicates.
function makeAvatarZoomable(el, data) {
    const alt = `${data.firstName || ''} ${data.lastName || ''}`.trim();
    const url = cloudinaryAvatarLarge(data.avatarUrl);
    el.classList.add('avatar-zoomable');
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', alt ? `View ${alt}'s profile photo larger` : 'View profile photo larger');
    el.title = 'Tap to enlarge';
    el.onclick = () => openAvatarZoom(url, alt);
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAvatarZoom(url, alt); } };
}
function clearAvatarZoomable(el) {
    el.classList.remove('avatar-zoomable');
    el.removeAttribute('role');
    el.removeAttribute('tabindex');
    el.removeAttribute('aria-label');
    el.removeAttribute('title');
    el.onclick = null;
    el.onkeydown = null;
}

// Highest-scoring team on the roster this season (summed from scoreByTeam).
function bestTeam(season) {
    const weekly = season.weeklyScore || [];
    let best = null;
    (season.teams || []).forEach(t => {
        let total = 0;
        weekly.forEach(w => (w.scoreByTeam || []).forEach(st => { if (Number(st.teamId) === Number(t.id) || st.team === t.school) total += (st.score || 0); }));
        if (!best || total > best.total) best = { team: t, total };
    });
    return best;
}

// League rank for the profile user, by current-season cumulative score.
// { rank, tie, total } — or null when there's no honest answer.
//
// The season-underway gate lives here rather than at the call site because this
// is where the whole league is in hand, and the question is league-wide: a single
// manager's season entry can't tell you whether anyone has played. It has to be
// asked, too — before the season starts every cumulativeScore is 0, and any
// placement drawn from that is really just each manager's position in the DB
// result order wearing a rank's clothes.
async function computeRank(data, year) {
    try {
        if (!data.league) return null;
        const seasonParam = year ? `?season=${encodeURIComponent(year)}` : '';
        const res = await fetch(`/users/league/${data.league}${seasonParam}`, { headers: { 'Accept': 'application/json' } });
        if (!res.ok) return null;
        const users = await res.json();
        // Not "does this manager have a weekly entry" — the nightly scoring job
        // seeds zero-point weeks as soon as a week's games exist, so that fires
        // before kickoff. See public/season-scoring.js.
        if (!ccSeasonScoring.seasonHasScoring(users)) return null;
        // Competition ranking, so mid-season ties share a placement instead of
        // being split by document order. See public/league-rank.js.
        return ccLeagueRank.leagueRank(users, data._id);
    } catch (e) { return null; }
}

// League eyebrow over the franchise name. The league a manager plays in is
// otherwise invisible to them after their invite, and this is the one tile every
// manager looks at. Its own line rather than appended to the "Managed by" line,
// which wraps mid-name on a phone.
function heroLeagueHtml() {
    const league = ccLeague.name();
    return league ? `<div class="uh-hero-league">${escapeHtml(league)}</div>` : '';
}

function statTile(valueHtml, label) {
    return `<div class="stat"><span class="stat-value">${valueHtml}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
}

// The logged-in user's own id (from the Auth0 session), used to decide whether
// to show the Edit control.
function currentUserId() {
    try { return (userState.user_metadata.metadata.userId) || window.localStorage.getItem('userId'); }
    catch (e) { return window.localStorage.getItem('userId'); }
}

// Refresh the bento hero tile's identity after a profile edit (name/avatar),
// without re-fetching/re-rendering the whole grid.
function refreshHeroIdentity(data, season) {
    const manager = `${data.firstName || ''} ${data.lastName || ''}`.trim();
    const franchise = season.franchiseName || `${data.firstName || 'Unnamed'}'s Team`;
    const av = document.getElementById('uh-hero-av');
    if (av) renderAvatar(av, data);
    const nameEl = document.querySelector('.uh-hero-name');
    if (nameEl) nameEl.textContent = franchise;
    const subEl = document.querySelector('.uh-hero-sub');
    if (subEl) subEl.textContent = franchise && season.franchiseName ? `Managed by ${manager}` : manager;
    document.title = ccLeague.title(franchise || manager);
}

// ---------- Edit modal (franchise name + avatar upload) ----------

function setupEditModal(data, season, franchiseEditable) {
    // Franchise name is per-season — until the active season exists on the doc
    // (i.e. the league has drafted), there's nothing to name, so the field is
    // locked and only the avatar can be changed.
    franchiseEditable = franchiseEditable !== false;
    const btn = document.querySelector('[edit-profile-btn]');
    const modal = document.querySelector('[profile-modal]');
    const nameInput = document.querySelector('[profile-name-input]');
    const nameNote = document.querySelector('[profile-name-note]');
    const modalAvatar = document.querySelector('[profile-modal-avatar]');
    const fileInput = document.querySelector('[profile-file-input]');
    const uploadBtn = document.querySelector('[profile-upload-btn]');
    const status = document.querySelector('[profile-upload-status]');
    const errorEl = document.querySelector('[profile-modal-error]');
    const saveBtn = document.querySelector('[profile-save-btn]');
    const cancelBtn = document.querySelector('[profile-cancel-btn]');
    if (!btn || !modal || btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.hidden = false;

    let pendingAvatar; // undefined = unchanged; string/null = new value to save

    const cloudinaryReady = !!(CLOUDINARY && CLOUDINARY.cloudName && CLOUDINARY.uploadPreset);

    function showError(msg) { errorEl.textContent = msg; errorEl.hidden = !msg; }

    function open() {
        pendingAvatar = undefined;
        if (franchiseEditable) {
            nameInput.value = season.franchiseName || '';
            nameInput.disabled = false;
            nameInput.placeholder = 'Name your team';
        } else {
            nameInput.value = '';
            nameInput.disabled = true;
            nameInput.placeholder = 'Available after the draft';
        }
        if (nameNote) { nameNote.textContent = franchiseEditable ? '' : 'You can name your team once your league drafts this season.'; nameNote.hidden = franchiseEditable; }
        renderAvatar(modalAvatar, data);
        showError('');
        // Set the upload control's state every open so a missing Cloudinary
        // config surfaces a persistent reason rather than a silently-dead button.
        uploadBtn.disabled = !cloudinaryReady;
        status.textContent = cloudinaryReady ? '' : 'Photo upload unavailable';
        modal.hidden = false;
        // Mounted on first open rather than at load: it costs a fetch and a
        // service-worker registration, and most page views never open this modal.
        // mount() is idempotent, so re-opening is free.
        // push-alerts.js loads from the navbar, after this file, so a ?setup=1
        // open can run before it has; every deferred script has run by
        // DOMContentLoaded.
        const mountAlerts = () => { if (window.PushAlerts) window.PushAlerts.mount(document.querySelector('[push-alerts]')); };
        if (window.PushAlerts || document.readyState !== 'loading') mountAlerts();
        else document.addEventListener('DOMContentLoaded', mountAlerts, { once: true });
    }
    function close() { modal.hidden = true; }

    btn.addEventListener('click', open);
    cancelBtn.addEventListener('click', close);
    wireAccountDeletion();

    // Arriving from the first-login onboarding nudge opens the editor straight away.
    if (new URLSearchParams(window.location.search).get('setup') === '1') open();
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });

    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        showError('');
        status.textContent = 'Uploading…';
        uploadBtn.disabled = true;
        try {
            const form = new FormData();
            form.append('file', file);
            form.append('upload_preset', CLOUDINARY.uploadPreset);
            const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY.cloudName}/image/upload`, { method: 'POST', body: form });
            if (!res.ok) throw new Error('Upload failed');
            const out = await res.json();
            pendingAvatar = out.secure_url;
            renderAvatar(modalAvatar, { avatarUrl: pendingAvatar });
            status.textContent = 'Photo ready — click Save';
        } catch (e) {
            status.textContent = '';
            showError('Upload failed. Try a different image.');
        } finally {
            uploadBtn.disabled = !cloudinaryReady;
            fileInput.value = '';
        }
    });

    saveBtn.addEventListener('click', async () => {
        showError('');
        saveBtn.disabled = true;
        const body = {};
        if (franchiseEditable) body.franchiseName = nameInput.value;
        if (pendingAvatar !== undefined) body.avatarUrl = pendingAvatar;
        try {
            const res = await fetch('/users/me/profile', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const out = await res.json();
            if (!res.ok) throw new Error(out.message || 'Save failed');
            data.avatarUrl = out.avatarUrl;
            if (franchiseEditable) season.franchiseName = out.franchiseName;
            refreshHeroIdentity(data, season);
            close();
        } catch (e) {
            showError(e.message || 'Save failed.');
        } finally {
            saveBtn.disabled = false;
        }
    });
}

// "Delete account" at the foot of the profile editor. Typing DELETE arms the
// button; afterwards /logout ends the session (in the iOS app too).
function wireAccountDeletion() {
    const opener = document.querySelector('[account-delete-open]');
    if (!opener) return;
    const panel = document.querySelector('[account-delete-panel]');
    const input = document.querySelector('[account-delete-input]');
    const confirmBtn = document.querySelector('[account-delete-confirm]');
    const errorEl = document.querySelector('[account-delete-error]');
    const typed = () => input.value.trim().toUpperCase() === 'DELETE';

    opener.addEventListener('click', () => {
        panel.hidden = !panel.hidden;
        if (!panel.hidden) input.focus();
    });
    input.addEventListener('input', () => { confirmBtn.disabled = !typed(); });
    confirmBtn.addEventListener('click', async () => {
        if (!typed()) return;
        confirmBtn.disabled = true;
        errorEl.hidden = true;
        try {
            const res = await fetch('/users/me/account', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirm: 'DELETE' })
            });
            const out = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(out.message || 'Could not delete your account.');
            try { window.localStorage.clear(); window.sessionStorage.clear(); } catch (e) { /* private window */ }
            window.location.assign('/logout');
        } catch (e) {
            errorEl.textContent = e.message;
            errorEl.hidden = false;
            confirmBtn.disabled = false;
        }
    });
}

// Column model for the weekly table. Each entry is mapped to its real week
// (regular weeks by number, postseason folded into one column) rather than by
// array position, so scores never land under the wrong header. Only weeks that
// have actually been played are included (plus Postseason once it exists), so
// the table isn't padded out with a wall of empty future columns — which also
// keeps it far narrower on mobile.
function weeklyColumns(season) {
    const weekly = (season && season.weeklyScore) || [];
    const isPost = (w) => w.season === 'postseason' || w.week > 16;

    const regularByWeek = {};
    let maxWeek = 0;
    weekly.forEach(w => { if (!isPost(w)) { regularByWeek[w.week] = w; if (w.week > maxWeek) maxWeek = w.week; } });

    // Fold any/all postseason entries into a single synthetic column.
    const postEntries = weekly.filter(isPost);
    let postseason = null;
    if (postEntries.length) {
        postseason = {
            score: postEntries.reduce((s, w) => s + (w.score || 0), 0),
            scoreByTeam: postEntries.flatMap(w => w.scoreByTeam || [])
        };
    }

    const columns = [];
    for (let wk = 1; wk <= maxWeek; wk++) {
        columns.push({ label: String(wk), ariaLabel: 'Week ' + wk, entry: regularByWeek[wk] || null });
    }
    if (postseason) columns.push({ label: 'Post&shy;season', ariaLabel: 'Postseason', entry: postseason });
    return columns;
}

// The points a team banked in one column (bye / not yet played -> null).
// Matches by stable teamId (rename-safe), falling back to the school string for
// any legacy entry stored without a teamId. `team` is the roster team {id, school}.
function columnTeamScore(entry, team) {
    if (!entry) return null;
    const games = (entry.scoreByTeam || []).filter(o => Number(o.teamId) === Number(team.id) || o.team === team.school);
    if (!games.length) return null;
    return games.reduce((s, g) => s + (g.score || 0), 0);
}

function displayTeams(data) {
    const head = document.querySelector('[user-table-head]');
    const body = document.querySelector('[user-table-body]');
    const season = uhSeasonFor(data, uhActiveYear);
    const teams = season.teams || [];
    const columns = weeklyColumns(season);

    // Header (generated so it always matches the columns actually shown, and so
    // the week numbers carry an accessible "Week N" label for screen readers).
    let headHtml = '<tr><th class="sticky-header team-header" scope="col">Team</th>';
    columns.forEach(c => {
        headHtml += `<th class="team-header" scope="col" aria-label="${c.ariaLabel}">${c.label}</th>`;
    });
    headHtml += '<th class="sticky-header-score team-header" scope="col">Team Score</th></tr>';
    if (head) head.innerHTML = headHtml;

    // Highlight the season's best single team-game and best week (top weekly
    // total) — the standout cells, tie-inclusive.
    let bestGame = 0;
    teams.forEach(t => columns.forEach(c => { const s = columnTeamScore(c.entry, t); if (s != null && s > bestGame) bestGame = s; }));
    let bestWeek = 0;
    columns.forEach(c => { if (c.entry && (c.entry.score || 0) > bestWeek) bestWeek = c.entry.score || 0; });

    let str = '';
    teams.forEach(team => {
        let totalScore = 0;
        let cells = '';
        columns.forEach(c => {
            const s = columnTeamScore(c.entry, team);
            if (!c.entry) { cells += '<td class="cell-future"></td>'; return; }   // week not played yet
            if (s == null) { cells += '<td class="cell-bye">–</td>'; return; }    // bye / no game
            totalScore += s;
            const best = (s === bestGame && s > 0) ? ' cell-best' : '';
            cells += `<td class="${best}">${s}</td>`;
        });
        const refLink = `/team?team=${team.id}`;
        str += '<tr><th class="team-header sticky-header" scope="row">'
            + '<a href="' + refLink + '"><img src="' + ccLogo(team.logos) + '" alt="' + escapeHtml(team.mascot) + '">'
            + escapeHtml(team.school) + '</a></th>'
            + cells
            + '<th class="sticky-header-score">' + totalScore + '</th></tr>';
    });

    // Cumulative row: the whole-week total per column, best week highlighted.
    str += '<tr class="cumulative-row"><th class="team-header sticky-header" scope="row">Cumulative Score</th>';
    columns.forEach(c => {
        if (!c.entry) { str += '<td class="cell-future"></td>'; return; }
        const v = c.entry.score || 0;
        const best = (v === bestWeek && v > 0) ? ' cell-best' : '';
        str += `<td class="${best}">${v}</td>`;
    });
    str += '<th class="sticky-header-score">' + (season.cumulativeScore || 0) + '</th></tr>';

    body.innerHTML = str;
}

// Cumulative-points-over-the-season line chart for this manager. Hidden until
// there are at least two scored weeks (a single point isn't a trend).
let profileChart = null;
function renderProfileChart(data) {
    const section = document.querySelector('[profile-chart-section]');
    const canvas = document.getElementById('profile-chart');
    if (!section || !canvas || typeof Chart === 'undefined') return;

    const season = uhSeasonFor(data, uhActiveYear);
    const cols = weeklyColumns(season);
    let cum = 0;
    const labels = [], points = [];
    cols.forEach(c => {
        if (!c.entry) return;   // skip any unplayed gap
        cum += c.entry.score || 0;
        labels.push(c.ariaLabel === 'Postseason' ? 'Post' : c.ariaLabel.replace('Week', 'Wk'));
        points.push(cum);
    });

    if (points.length < 2) { section.hidden = true; return; }
    section.hidden = false;
    if (profileChart) profileChart.destroy();
    profileChart = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'Cumulative points', data: points,
                borderColor: '#8E8CF0', backgroundColor: 'rgba(142,140,240,0.15)',
                fill: true, tension: 0.3, pointRadius: 3, pointBackgroundColor: '#8E8CF0'
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { intersect: false, mode: 'index' } },
            scales: {
                x: { grid: { color: '#2A2E42' }, ticks: { color: '#A4A9C2' } },
                y: { beginAtZero: true, grid: { color: '#2A2E42' }, ticks: { color: '#A4A9C2' } }
            }
        }
    });
}

// Every rostered team's games for one week in ONE request, grouped per team id.
// See the twin in public/standings.js — asking per team is an N+1, and the
// requests do not parallelise away because they queue behind the M0 tier's
// ceiling. A game is mapped to BOTH its rostered sides, matching what the
// per-team route returned.
async function getGamesByTeam(season, week, teamIds) {
    const ids = [...new Set((teamIds || []).filter(id => id != null))];
    if (!ids.length) return new Map();

    const seasonQ = uhActiveYear ? '&season=' + encodeURIComponent(uhActiveYear) : '';
    let games = [];
    try {
        const res = await fetch(`/games/seasonType/${season}/week/${week}/teams?ids=${encodeURIComponent(ids.join(','))}${seasonQ}`,
            { headers: { 'Accept': 'application/json' } });
        if (res.status !== 200) {
            const body = await res.json().catch(() => ({}));
            console.error(`Could not load games for week ${week}: ${body.message || res.status}`);
            return new Map();
        }
        games = await res.json();
    } catch (e) {
        console.error(`Could not load games for week ${week}: ${e.message}`);
        return new Map();
    }

    const byTeam = new Map(ids.map(id => [String(id), []]));
    games.forEach(g => {
        [g.homeId, g.awayId].forEach(side => {
            const k = String(side);
            if (byTeam.has(k)) byTeam.get(k).push(g);
        });
    });
    return byTeam;
}

async function getRankings (week, seasonType, seasonYear) {
    // seasonYear is the league's active season (from the user's roster), NOT the
    // wall-clock year — otherwise, once the calendar rolls past the season (e.g.
    // viewing the 2025 season in 2026, or bowl games in January), this fetches a
    // year with no rankings and returns nothing.
    if (seasonYear == null) seasonYear = new Date().getFullYear();

    var response = await fetch(`/rankings/${seasonYear}`, {
        method: 'GET',
        headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
        }
    });

    var rankings = await response.json();

    // The week's doc (or the newest, for a week with none yet), then committee
    // over AP within it — see public/poll-pick.js.
    var weekRankings = ccPollPick.ranksFor(rankings, week, seasonType, seasonYear);

    // Always hand back an array so callers can safely call .findIndex even when
    // the requested week/season has no rankings loaded.
    return Array.isArray(weekRankings) ? weekRankings : [];
}

async function getTeamLogos (game) {

    const teams = [game.awayId, game.homeId];

    const teamsJson = {
        teams: teams
    };

    var teamsPromise = await fetch('/teams/teamLogos', {
        method: 'POST',
        headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
        },
        body: JSON.stringify(teamsJson),
    });

    var teamLogos = await teamsPromise;
    var response = await teamLogos.json();

    if (teamLogos.status == 200) {
        var awayTeamLogo = response.find((element) => element.id == game.awayId);
        var homeTeamLogo = response.find((element) => element.id == game.homeId);

        if (awayTeamLogo == null) {
            awayTeamLogo = '<i class="fa-solid fa-helmet-un" style="padding-right: 5px;"></i>';
        } else {
            awayTeamLogo = '<img src="' + ccLogo(awayTeamLogo.logos) + '" style="padding-right: 5px;">';
        }

        if (homeTeamLogo == null) {
            homeTeamLogo = '<i class="fa-solid fa-helmet-un" style="padding-right: 5px;"></i>';
        } else {
            homeTeamLogo = '<img src="' + ccLogo(homeTeamLogo.logos) + '" style="padding-right: 5px;">';
        }

        const logoResponse = {awayTeamLogo, homeTeamLogo};
        return logoResponse;
    } else {
        console.log(response.message);
    }
}

async function getAllBettingLines (seasonYear) {
    // Same as getRankings: use the league's active season, not the wall-clock
    // year, so betting lines are fetched for the season actually being viewed.
    if (seasonYear == null) seasonYear = new Date().getFullYear();

    var bettingPromise = await fetch(`/betting-lines/${seasonYear}`, {
        method: 'GET',
        headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json'
        }
    });

    var bettingLines = await bettingPromise;
    var response = await bettingLines.json();

    if (bettingLines.status == 200) {
        return response;
    } else {
        console.log(response.message);
        return [];   // degrade gracefully: no lines rather than undefined
    }
}

// Returns the points a given team earned in a specific game, found by
// (teamId, gameId) anywhere in the season's weeklyScore. This avoids the old
// weeklyScore[gameWeek - 1] index math — which broke for the postseason bucket
// (gameWeek "17" indexed slot 16, which only lines up by coincidence) — and
// safely returns 0 when the game hasn't been scored yet instead of throwing.
function teamGameScoreById(weeklyScore, teamId, gameId) {
    if (!Array.isArray(weeklyScore)) return 0;
    for (var i = 0; i < weeklyScore.length; i++) {
        var sbt = weeklyScore[i] && weeklyScore[i].scoreByTeam;
        if (!Array.isArray(sbt)) continue;
        var match = sbt.find(o => o.teamId == teamId && o.gameId == gameId);
        if (match && typeof match.score === 'number') return match.score;
    }
    return 0;
}

// Tap a game card's "+N" badge to reveal WHICH scoring rule earned the points.
// Lazily fetches the breakdown (server reuses the real engine on the game's
// week rankings + the league's config) and shows it under the card; tapping
// again hides it. Delegated so it covers every game card on the page.
document.addEventListener('click', async function (e) {
    var btn = e.target && e.target.closest && e.target.closest('.score-explain');
    if (!btn) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    var card = btn.closest('.game-card');
    if (!card) return;
    var open = card.querySelector('.gc-breakdown');
    if (open) { open.remove(); btn.classList.remove('is-open'); return; }
    var league = (typeof userData !== 'undefined' && userData && userData.league) || '';
    var teamId = btn.getAttribute('data-team');
    var gameId = btn.getAttribute('data-game');
    var banked = Number(btn.getAttribute('data-pts'));
    var box = document.createElement('div');
    box.className = 'gc-breakdown';
    box.textContent = 'Loading…';
    card.appendChild(box);
    btn.classList.add('is-open');
    try {
        var seasonParam = uhActiveYear ? '&season=' + encodeURIComponent(uhActiveYear) : '';
        var res = await fetch('/scoring-config/' + encodeURIComponent(league) + '/explain?teamId='
            + encodeURIComponent(teamId) + '&gameId=' + encodeURIComponent(gameId) + seasonParam, { headers: { Accept: 'application/json' } });
        var data = await res.json();
        if (!res.ok || !data || !Array.isArray(data.matched)) { box.textContent = 'Breakdown unavailable.'; return; }
        if (!data.matched.length) { box.textContent = 'No scoring rule applied to this game.'; return; }
        var rows = data.matched.map(function (m) {
            return '<div class="bd-row"><span class="bd-pts">+' + m.points + '</span><span class="bd-label">' + m.label + '</span></div>';
        }).join('');
        var isPast = uhActiveYear !== String(window.APP_YEAR);
        var note = (typeof data.total === 'number' && data.total !== banked)
            ? '<div class="bd-note">' + (isPast ? 'Scored under ' + uhActiveYear + ' rules.' : 'Scoring rules or rankings changed since this game was scored, so this differs from the banked +' + banked + '.') + '</div>'
            : '';
        box.innerHTML = rows + note;
    } catch (err) {
        box.textContent = 'Breakdown unavailable.';
    }
});

// Fetch every team logo the week's games need in ONE request, returning a
// { teamId: <img html> } map. Replaces the old per-game POST to
// /teams/teamLogos (one round-trip per game); missing teams fall back to the
// helmet icon at lookup time.
async function batchTeamLogos(games) {
    const ids = [...new Set((games || []).flatMap(g => [g.awayId, g.homeId]))];
    const map = {};
    if (!ids.length) return map;
    try {
        const res = await fetch('/teams/teamLogos', {
            method: 'POST',
            headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ teams: ids })
        });
        if (res.status === 200) {
            (await res.json()).forEach(t => {
                if (t && t.logos && t.logos.length) map[t.id] = '<img src="' + ccLogo(t.logos) + '" style="padding-right: 5px;">';
            });
        }
    } catch (e) { /* fall back to helmet icons */ }
    return map;
}
function logoHtmlFromMap(map, teamId) {
    return map[teamId] || '<i class="fa-solid fa-helmet-un" style="padding-right: 5px;"></i>';
}

// Builds one game card. The green "+N" badge shows the fantasy points a
// ROSTERED team earned in this game (from the season's weeklyScore) and only
// when that's > 0 — so a team that earned nothing (or isn't yours) shows no
// badge, while your teams stay identifiable by their bold name. The caret
// marks the winner, independent of the badge. This reads the same per-game
// values the weekly table uses, so there's no league-specific special-casing.
function buildGameCard(game, rosteredIds, logoMap, rankingsInfo, allBettingLines) {
    const rankOf = (school) => {
        const i = rankingsInfo.findIndex(e => e.school === school);
        return i > -1 ? rankingsInfo[i].rank : '';
    };
    const rankHtml = (r) => `<p style="display: inline; padding-right: 5px; color: #A4A9C2;">${r}</p>`;

    // Betting spread (formattedSpread names the favored team + line).
    const lines = allBettingLines.find(b => b.homeTeam == game.homeTeam && b.awayTeam == game.awayTeam)?.lines;
    const chosen = lines && (lines.find(l => l.provider == 'DraftKings') || lines[0]);
    const parts = chosen?.formattedSpread?.split('-');
    let awayLine = '', homeLine = '';
    if (parts) {
        awayLine = (parts[0]?.trim() == game.awayTeam) ? parts.at(-1) : '';
        homeLine = (parts[0]?.trim() == game.homeTeam) ? parts.at(-1) : '';
    }
    const lineHtml = (v) => `<span class="betting-line">${v ? '-' + v : ''}</span>`;

    const awayRostered = rosteredIds.has(game.awayId);
    const homeRostered = rosteredIds.has(game.homeId);
    const nameHtml = (id, name, rostered, logo) =>
        `<a href="/team?team=${id}">${logo}${rostered ? '<strong>' + name + '</strong>' : name}</a>`;

    const awayCol = nameHtml(game.awayId, game.awayTeam, awayRostered, logoHtmlFromMap(logoMap, game.awayId) + rankHtml(rankOf(game.awayTeam))) + lineHtml(awayLine);
    const homeCol = nameHtml(game.homeId, game.homeTeam, homeRostered, logoHtmlFromMap(logoMap, game.homeId) + rankHtml(rankOf(game.homeTeam))) + lineHtml(homeLine);

    // A rostered team's points for this game -> a green badge cell, or '' at 0.
    const badgeCell = (id, rostered) => {
        if (!rostered) return '';
        const pts = teamGameScoreById(uhSeasonFor(userData, uhActiveYear).weeklyScore, id, game.id);
        // The badge is a button: tap to reveal WHY this team earned these points
        // (which scoring rule fired). See the delegated handler below.
        if (pts <= 0) return '';
        if (uhActiveYear !== String(window.APP_YEAR) && !uhHasFrozenConfig) {
            return `<td class="score-added"><strong>+${pts}</strong></td>`;
        }
        return `<td class="score-added"><button type="button" class="score-explain" data-team="${id}" data-game="${game.id}" data-pts="${pts}" title="Why these points?"><strong>+${pts}</strong></button></td>`;
    };
    const caret = '<i class="fa-solid fa-caret-left" style="padding-left: 2px;"></i>';

    const isLive = !game.completed && game.startDate && new Date(game.startDate) < new Date();
    const hasLiveScores = isLive && game.homePoints != null && game.awayPoints != null;

    let awayScore, homeScore, liveStatus = '';
    if (game.completed) {
        const awayWon = game.awayPoints > game.homePoints;
        const homeWon = game.homePoints > game.awayPoints;
        awayScore = (game.awayPoints ?? 0) + (awayWon ? caret : '') + '</td>' + badgeCell(game.awayId, awayRostered);
        homeScore = (game.homePoints ?? 0) + (homeWon ? caret : '') + '</td>' + badgeCell(game.homeId, homeRostered);
    } else if (hasLiveScores) {
        awayScore = '<span class="gc-live-pts">' + game.awayPoints + '</span></td>';
        homeScore = '<span class="gc-live-pts">' + game.homePoints + '</span></td>';
        var clockDisplay = '';
        if (game.period) {
            var qtr = game.period <= 4 ? 'Q' + game.period : 'OT' + (game.period > 5 ? game.period - 4 : '');
            clockDisplay = game.clock ? qtr + ' ' + game.clock : qtr;
        }
        // CFBD reports possession as the SIDE ('home' / 'away'), not a team name —
        // the old `=== game.homeTeam` comparison was never true, so this marker
        // never actually drew. A team-name match stays as a fallback.
        var possSide = String(game.possession || '').toLowerCase();
        var homeHasBall = possSide === 'home' || game.possession === game.homeTeam;
        var awayHasBall = possSide === 'away' || game.possession === game.awayTeam;
        // Rendered on BOTH rows and merely HIDDEN on the one without the ball —
        // the same trick the scoreboard's winner caret uses (.sb-win). Prepending
        // it only to the possessing row would shift that score right by the width
        // of the icon, knocking the two scores out of a single column. Nothing is
        // emitted at all when neither side has possession, so a card with no
        // possession data doesn't pay for an indent it never shows.
        if (awayHasBall || homeHasBall) {
            var ball = function (has) {
                return '<i class="fa-solid fa-football gc-poss' + (has ? ' has-ball' : '') + '"'
                    + (has ? ' aria-label="Has possession"' : ' aria-hidden="true"') + '></i> ';
            };
            awayScore = ball(awayHasBall) + awayScore;
            homeScore = ball(homeHasBall) + homeScore;
        }
        liveStatus = clockDisplay ? '<tr><td colspan="3" class="gc-clock">' + clockDisplay + '</td></tr>' : '';

        // Down-and-distance. Rides along free in the scoreboard poll the app
        // already pays for (modules/scoreboard.js) and is cleared the moment a
        // game goes final, so its presence is itself the "this game is live"
        // signal.
        //
        // The last play description is deliberately not here, matching the
        // league scoreboard: the situation is what reads at a glance on a card,
        // and the game detail page one tap away carries the prose.
        if (game.situation) {
            liveStatus += '<tr><td colspan="3" class="gc-live-line">'
                + '<span class="gc-situation">' + escapeHtml(game.situation) + '</span>'
                + '</td></tr>';
        }
    } else {
        // The date has to come from ccKickoff too, not just the time: a TBD
        // kickoff is midnight EASTERN, a day earlier read locally. The card
        // said TBD on the wrong day (public/kickoff-day.js).
        const tbd = game.startTimeTbd;
        const dayAbbr = window.ccKickoff.dayAbbr(game.startDate, tbd);
        awayScore = '<span class="gc-date">' + dayAbbr + ' ' + window.ccKickoff.monthDay(game.startDate, tbd) + '</span></td>';
        homeScore = '<span class="gc-time">' + window.ccKickoff.time(game.startDate, tbd) + '</span></td>';
    }

    // data-game is what the live refresh below patches against — without an id
    // on the card there is no way to replace one game's markup in place.
    var cardOpen = game.id
        ? '<a href="/game/' + game.id + '" data-game="' + game.id + '" class="game-card gc-clickable' + (isLive ? ' gc-live' : '') + '">'
        : '<div class="game-card' + (isLive ? ' gc-live' : '') + '">';
    var cardClose = game.id ? '</a>' : '</div>';

    return cardOpen + '<table class="game-table"><tbody><tr></tr>'
        + '<tr><td class="gc-team">' + awayCol + '</td><td class="gc-divider"></td><td class="gc-score">' + awayScore + '</tr>'
        + '<tr><td class="gc-team">' + homeCol + '</td><td class="gc-divider"></td><td class="gc-score">' + homeScore + '</tr>'
        + liveStatus
        + (game.outlet ? '<tr><td class="game-broadcast">' + (window.ccIcon ? window.ccIcon('broadcast', { size: 15 }) : '') + ' ' + game.outlet + (game.weather && game.weather.emoji && window.ccWeatherEmoji && window.ccWeatherEmoji[game.weather.emoji] ? ' <span class="game-weather" title="' + (game.weather.condition || '') + (game.weather.temp != null ? ' · ' + game.weather.temp + '°F' : '') + '">' + window.ccWeatherEmoji[game.weather.emoji] + '</span>' : '') + '</td></tr>' : '')
        + '<tr><td class="game-notes">' + (game.notes || '') + '</td></tr>'
        + '</tbody></table>' + cardClose;
}

// Live game-card refresh state. Declared ahead of displaySchedule (its first
// writer) so the initialization can never land after a call to it.
var UH_LIVE_MS = 30000;
var uhLive = { timer: null, ctx: null };

async function displaySchedule(data) {
    const scheduleContainer = document.querySelector('[schedule-body]');

    let week = window.localStorage.getItem('weekCode').substring(5);
    let seasonType = 'regular';
    let rankingsInfo;
    const seasonYear = uhSeasonFor(data, uhActiveYear).season;

    if (week == '17') {
        rankingsInfo = await getRankings((week - 1), seasonType, seasonYear);
        seasonType = 'postseason';
        week = 1;
    } else {
        rankingsInfo = await getRankings(week, seasonType, seasonYear);
    }

    const allBettingLines = await getAllBettingLines(seasonYear) || [];

    // Fetch each roster team's games in parallel, then all logos in one request.
    const teamsList = uhSeasonFor(data, uhActiveYear).teams || [];
    const rosteredIds = new Set(teamsList.map(t => t.id));
    const gamesByTeamId = await getGamesByTeam(seasonType, week, teamsList.map(t => t.id));

    // Dedup by game id (a game between two rostered teams is mapped to both).
    const gamesById = new Map();
    [...gamesByTeamId.values()].flat().forEach(g => { if (!gamesById.has(g.id)) gamesById.set(g.id, g); });
    const games = [...gamesById.values()];

    const logoMap = await batchTeamLogos(games);

    const cards = games
        .map(g => ({ startDate: g.startDate || '', html: buildGameCard(g, rosteredIds, logoMap, rankingsInfo, allBettingLines) }))
        .sort((a, b) => new Date(a.startDate || 0) - new Date(b.startDate || 0));

    if (cards.length) {
        scheduleContainer.innerHTML = cards.map(c => c.html).join('');
    } else {
        scheduleContainer.innerHTML = '<div id="no-games-container"></div>';
        showRandomNoGamesMessage();
    }

    document.querySelector('.football-loader').style.display = 'none';
    document.querySelector('[schedule-body]').style.display = 'flex';

    // Everything the card renderer needs, kept so the live refresh below can
    // rebuild one card without re-running this whole function (which would
    // refetch rankings, betting lines, every team's games and every logo).
    uhLive.ctx = { seasonType, week, games, rosteredIds, logoMap, rankingsInfo, allBettingLines, teamsList };
    uhScheduleLive();
}

// ---- live game-card refresh -------------------------------------------------
//
// The league scoreboard has patched its live cards every 30s since it shipped;
// My Team never did, so a game's clock, score and possession were as old as the
// page load. Same cadence and same hidden-tab rule as public/scoreboard.js, but
// a much narrower fetch: only the rostered teams sitting in a game that has
// kicked off get re-read — one or two of a manager's eleven on a normal
// Saturday, and zero the rest of the week.
//
// Known gap: the green +points badge comes from the userData snapshot taken at
// page load, so a game that goes final under a live refresh shows the final
// score without its badge until the next load. That is unchanged from before —
// the card used not to update at all — so it is a gap, not a regression.

function uhScheduleLive() {
    clearTimeout(uhLive.timer);
    if (!uhLive.ctx) return;
    // Every game on the list is final: nothing can change again, so a timer
    // here would tick for the rest of the session for no reason.
    if (uhLive.ctx.games.every(g => g.completed)) return;
    // A hidden tab is a phone in a pocket. The visibilitychange handler catches
    // up on the way back, so stopping costs nothing.
    if (document.hidden) return;
    uhLive.timer = setTimeout(uhRefreshLive, UH_LIVE_MS);
}

async function uhRefreshLive() {
    const c = uhLive.ctx;
    if (!c) return;

    // "Kicked off and not final" rather than "has a period", so a game that
    // starts while the page sits open flips from its kickoff time to live
    // scores on its own instead of waiting for a reload.
    const nowMs = Date.now();
    const live = c.games.filter(g => !g.completed && g.startDate && Date.parse(g.startDate) <= nowMs);

    if (live.length) {
        const wanted = new Set();
        live.forEach(g => {
            if (c.rosteredIds.has(g.homeId)) wanted.add(g.homeId);
            if (c.rosteredIds.has(g.awayId)) wanted.add(g.awayId);
        });
        const teams = c.teamsList.filter(t => wanted.has(t.id));

        try {
            const freshByTeam = await getGamesByTeam(c.seasonType, c.week, teams.map(t => t.id));
            const fresh = [...freshByTeam.values()].flat();
            fresh.forEach(g => {
                const i = c.games.findIndex(x => x.id === g.id);
                if (i > -1) c.games[i] = g;

                // Patch in place rather than repainting the list — a manager
                // scrolled halfway down their slate should not get yanked back
                // to the top every 30 seconds.
                const card = document.querySelector('.game-card[data-game="' + g.id + '"]');
                if (!card) return;
                const holder = document.createElement('div');
                holder.innerHTML = buildGameCard(g, c.rosteredIds, c.logoMap, c.rankingsInfo, c.allBettingLines);
                const next = holder.firstChild;
                card.className = next.className;
                card.innerHTML = next.innerHTML;
            });
        } catch (err) {
            // A dropped refresh is a stale clock, not a broken page.
            console.error('Live game-card refresh failed:', err);
        }
    }

    uhScheduleLive();
}

document.addEventListener('visibilitychange', function () {
    if (document.hidden) { clearTimeout(uhLive.timer); return; }
    if (uhLive.ctx) uhRefreshLive();
});

// The league switcher's change handler lives in public/league.js, bound once
// for every page by the navbar partial (#319). It was duplicated here, and in
// seven other files, and none of the copies told the server.


const noGamesMessages = [
  `
  <div class="no-games-message lights-out">
    <div class="stadium-icon">🏟️</div>
    <h3>Field's Closed</h3>
    <p>Looks like the stadium lights are off. No games today.</p>
    <p class="suggestion">Try screaming at a referee in your backyard to stay in shape.</p>
  </div>
  `,
  `
  <div class="no-games-message mascot-strike">
    <div class="tiger-icon">🐯</div>
    <h3>Mascots on Strike</h3>
    <p>No games this week. Demanding more glitter cannons and fewer kickoffs.</p>
    <p class="suggestion">Solidarity forever. But fantasy points never.</p>
  </div>
  `,
  `
  <div class="no-games-message smoke-time">
    <div class="football-icon">🏈</div>
    <h3>Fantasy Engine Cooling Down</h3>
    <p>No games today. Even algorithms need a water break.</p>
    <p class="suggestion">Maybe check your lineup. Or don't. We’re not your coach.</p>
  </div>
  `
];

function showRandomNoGamesMessage() {
  const container = document.getElementById("no-games-container");
  const randomIndex = Math.floor(Math.random() * noGamesMessages.length);
  container.innerHTML = noGamesMessages[randomIndex];
  // The My Team games drawer is football-only (data-page-sport="football").
  mascotForEmoji(container, 'football');
}

// The empty state's emoji becomes the mascot (Laces, or Dribbles where the page
// is about basketball). Same spot, same message; standing still, since nothing
// is running.
function mascotForEmoji(container, sport) {
  if (!window.ccMascot || !container) return;
  const em = container.querySelector('.emoji, .tiger-icon, .football-icon');
  if (em) em.outerHTML = `<div class="ccm-empty-mascot" aria-hidden="true">${window.ccMascot.html({ size: 'full', sport: sport || window.ccMascot.sport(container) })}</div>`;
}



// The navbar owns the "My team" link + userId caching (views/partials/navbar.ejs).