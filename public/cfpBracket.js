(function () {
    var container = document.getElementById('cfp-bracket');

    function escapeHtml(s) {
        var d = document.createElement('div');
        d.textContent = s || '';
        return d.innerHTML;
    }

    function logo(logos) {
        return window.ccLogo ? window.ccLogo(logos) : (logos && logos[0] || '');
    }

    function colorHex(c) {
        if (!c) return null;
        return c.startsWith('#') ? c : '#' + c;
    }

    // The bracket pins Central on purpose — a postseason card says one date for
    // the whole league — but a TBD kickoff is not an instant to convert. CFBD
    // stores it as midnight EASTERN, so converting it to Central moves it to
    // the night before and the pill named the wrong day. ccKickoff reads those
    // in Eastern; everything with a real kickoff still converts to Central.
    function dateFmt(iso, tbd) {
        if (!iso) return '';
        if (tbd) {
            var p = window.ccKickoff.parts(iso, true);
            return p ? p.monthShort + ' ' + p.day : '';
        }
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return d.toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' }) +
            ' · ' + d.toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }) + ' CT';
    }

    function roundLabel(round) {
        var labels = {
            first_round: 'First Round',
            second_round: 'Second Round',
            quarterfinal: 'Quarterfinals',
            semifinal: 'Semifinals',
            championship: 'National Championship'
        };
        return labels[round] || round;
    }

    function roundShortLabel(round) {
        var labels = {
            first_round: 'R1',
            second_round: 'R2',
            quarterfinal: 'QF',
            semifinal: 'SF',
            championship: 'CHAMP'
        };
        return labels[round] || round;
    }

    // Phone tab names: short enough that all four fit across 375px. The
    // 24-team bracket (2027+) has five rounds, so its opening two go short.
    function roundTabLabel(round, roundCount) {
        var labels = roundCount > 4
            ? { first_round: 'Round 1', second_round: 'Round 2', quarterfinal: 'Quarters', semifinal: 'Semis', championship: 'Final' }
            : { first_round: 'First Round', quarterfinal: 'Quarters', semifinal: 'Semis', championship: 'Final' };
        return labels[round] || round;
    }

    // The payload's bracket shape; a payload from before it carried one is the
    // 12-team bracket.
    function cfpFormat(data) {
        return data.cfpFormat || { teamCount: 12, rounds: ['first_round', 'quarterfinal', 'semifinal', 'championship'], byeCount: 4, byeEntryRound: 'quarterfinal' };
    }

    // The round a phone opens on: the first with a game not yet final, so in
    // December it is this week's games, not last month's. A finished bracket
    // opens on the title game.
    function currentRoundIndex(rounds) {
        for (var i = 0; i < rounds.length; i++) {
            if (rounds[i].some(function (g) { return !(g.game && g.game.completed); })) return i;
        }
        return Math.max(0, rounds.length - 1);
    }

    // How much of the top of the window the navbar covers once the page has
    // scrolled. Not always its height: #navbar is position: sticky, but this
    // page sets overflow-x: hidden on html.cfp-page and its body (top of
    // cfpBracket.css, every width), which makes body its own scroll container,
    // so the bar scrolls away with the page and this returns 0 here today
    // (measured Dec 2026). It reads the CSS rather than assuming, so dropping
    // that rule would reserve the navbar's height instead of hiding a heading
    // under it. A sticky element only pins when every ancestor up to the
    // document's scroller is overflow: visible.
    function pinnedNavHeight() {
        var nav = document.getElementById('navbar');
        if (!nav) return 0;
        var pos = getComputedStyle(nav).position;
        if (pos !== 'sticky' && pos !== 'fixed') return 0;
        if (pos === 'sticky') {
            var root = document.scrollingElement || document.documentElement;
            var visible = function (el) { var o = getComputedStyle(el).overflowY; return !o || o === 'visible'; };
            var rootVisible = visible(document.documentElement);
            for (var e = nav.parentElement; e && e !== root; e = e.parentElement) {
                // body's overflow moves to the viewport when html's is visible.
                if (e === document.body && rootVisible) continue;
                if (!visible(e)) return 0;
            }
        }
        return nav.getBoundingClientRect().height;
    }

    // Scroll a section into view with a small gap above its heading, so it
    // doesn't land flush against the top edge (or under a pinned navbar).
    var JUMP_GAP_PX = 16;
    function jumpTo(selector) {
        var el = container.querySelector(selector);
        if (!el) return;
        var navH = pinnedNavHeight();
        var top = el.getBoundingClientRect().top + window.pageYOffset - navH - JUMP_GAP_PX;
        window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    }

    function statusPill(game) {
        if (!game) return '';
        if (game.completed) return '<span class="cfp-pill cfp-final">Final</span>';
        if (game.period) return '<span class="cfp-pill cfp-live">Q' + game.period + (game.clock ? ' ' + game.clock : '') + '</span>';
        if (game.startDate) return '<span class="cfp-pill cfp-scheduled">' + dateFmt(game.startDate, game.startTimeTbd) + '</span>';
        return '';
    }

    function teamCard(team, game, isWinner) {
        if (!team) {
            return '<div class="cfp-team cfp-team-tbd"><div class="cfp-team-seed">-</div>' +
                   '<div class="cfp-team-logo-wrap"><div class="cfp-team-logo-placeholder"></div></div>' +
                   '<div class="cfp-team-info"><span class="cfp-team-name">TBD</span></div></div>';
        }

        var teamColor = colorHex(team.color) || 'var(--cc-muted-2)';
        var score = team.score != null ? team.score : '';
        var winClass = isWinner ? ' cfp-winner' : '';
        var loserClass = (game && game.completed && !isWinner && team.score != null) ? ' cfp-loser' : '';

        var ownerHtml = '';
        if (team.owner) {
            var ownerColor = team.owner.color ? colorHex(team.owner.color) : 'var(--cc-interactive)';
            ownerHtml = '<a href="/userHome?user=' + team.owner.userId + '" class="cfp-owner" style="--owner-color:' + ownerColor + '">' +
                        escapeHtml(team.owner.franchise) + '</a>';
        }

        return '<div class="cfp-team' + winClass + loserClass + '" style="--team-color:' + teamColor + '">' +
               '<div class="cfp-team-seed">' + (team.seed || '-') + '</div>' +
               '<a href="/team?team=' + team.teamId + '" class="cfp-team-logo-wrap">' +
               '<img class="cfp-team-logo" src="' + logo(team.logos) + '" alt="' + escapeHtml(team.school) + '" onerror="this.style.display=\'none\'">' +
               '</a>' +
               '<div class="cfp-team-info">' +
               '<a href="/team?team=' + team.teamId + '" class="cfp-team-name">' + escapeHtml(team.school) + '</a>' +
               ownerHtml +
               '</div>' +
               (score !== '' ? '<div class="cfp-team-score">' + score + '</div>' : '') +
               '</div>';
    }

    function matchupCard(bracketGame, data) {
        var game = bracketGame.game;
        // A slot CFBD hasn't listed yet, from the hand-entered schedule: its
        // date, venue and TV draw where a real game's would. Kept apart from
        // `game` so the card stays unlinked and is never read as live.
        var sched = !game ? bracketGame.scheduled : null;
        var teams = bracketGame.teams || [];
        var t1 = teams[0] || null;
        var t2 = teams[1] || null;

        var winner = null;
        if (game && game.completed && t1 && t2 && t1.score != null && t2.score != null) {
            winner = t1.score > t2.score ? t1.teamId : (t2.score > t1.score ? t2.teamId : null);
        }

        var venueHtml = '';
        if (bracketGame.bowlName) {
            venueHtml += '<span class="cfp-game-bowl">' + escapeHtml(bracketGame.bowlName) + '</span>';
        }
        // The Rose Bowl is played in the Rose Bowl: a venue that only repeats
        // the bowl's name is left off rather than printed twice.
        var sameAsBowl = function (v) {
            return !!(v && bracketGame.bowlName && String(v).toLowerCase() === String(bracketGame.bowlName).toLowerCase());
        };
        var venue = (game && game.venue) || (sched && sched.venue) || bracketGame.projectedVenue;
        if (venue && !sameAsBowl(venue)) {
            venueHtml += (venueHtml ? '<span class="cfp-meta-dot"></span>' : '') +
                         '<span class="cfp-game-venue">' + escapeHtml(venue) + '</span>';
        }
        var outlet = (game && game.outlet) || (sched && sched.outlet);
        if (outlet) {
            venueHtml += (venueHtml ? '<span class="cfp-meta-dot"></span>' : '') +
                         '<span class="cfp-game-outlet"><i class="fas fa-tv"></i> ' + escapeHtml(outlet) + '</span>';
        }

        // Down-and-distance, live only. The field is nulled when a game finals,
        // but `completed` is checked too — it is the flag every ingest path
        // agrees on, and a stale "3rd & 7" under a final score reads as broken.
        if (game && !game.completed && game.situation) {
            venueHtml = '<span class="cfp-game-situation">' + escapeHtml(game.situation) + '</span>' +
                        (venueHtml ? '<span class="cfp-meta-dot"></span>' + venueHtml : '');
        }

        var roundPts = data.pointsByRound[bracketGame.round] || 0;
        var ptsLabel = roundPts ? '+' + roundPts + ' pts' : '';
        if (bracketGame.round === cfpFormat(data).byeEntryRound && data.pointsByRound.quarterfinalByeBonus) {
            ptsLabel += ' <span class="cfp-bye-bonus">(+' + data.pointsByRound.quarterfinalByeBonus + ' bye bonus)</span>';
        }

        var gameId = bracketGame.gameId;
        var clickAttr = gameId ? ' onclick="window.location.href=\'/game/' + gameId + '\'"' : '';
        var clickClass = gameId ? ' cfp-matchup-clickable' : '';

        return '<div class="cfp-matchup' + clickClass + '" data-round="' + bracketGame.round + '" data-slot="' + (bracketGame.bracketSlot || '') + '"' + clickAttr + '>' +
               '<div class="cfp-matchup-header">' +
               statusPill(game || (sched && sched.startDate ? { startDate: sched.startDate } : null)) +
               (ptsLabel ? '<span class="cfp-matchup-pts">' + ptsLabel + '</span>' : '') +
               '</div>' +
               teamCard(t1, game, t1 && winner === t1.teamId) +
               '<div class="cfp-matchup-divider"></div>' +
               teamCard(t2, game, t2 && winner === t2.teamId) +
               (venueHtml ? '<div class="cfp-matchup-meta">' + venueHtml + '</div>' : '') +
               '</div>';
    }

    function franchiseCard(franchise, data) {
        var color = franchise.color ? colorHex(franchise.color) : 'var(--cc-interactive)';
        var teamsHtml = franchise.teams.map(function (t) {
            var teamColor = colorHex(t.color) || 'var(--cc-muted-2)';
            return '<a href="/team?team=' + t.teamId + '" class="cfp-fs-team" style="--team-color:' + teamColor + '">' +
                   '<img src="' + logo(t.logos) + '" class="cfp-fs-logo" onerror="this.style.display=\'none\'">' +
                   '<span class="cfp-fs-seed">#' + t.seed + '</span>' +
                   '<span class="cfp-fs-school">' + escapeHtml(t.school) + '</span>' +
                   '</a>';
        }).join('');

        var avatarHtml = '';
        if (franchise.avatarUrl) {
            avatarHtml = '<img src="' + franchise.avatarUrl + '" class="cfp-franchise-avatar" onerror="this.style.display=\'none\'">';
        } else {
            var initials = (((franchise.firstName || '')[0] || '') + ((franchise.lastName || '')[0] || '')).toUpperCase() || '?';
            avatarHtml = '<span class="cfp-franchise-avatar cfp-franchise-avatar-initials" style="background:' + color + '">' + escapeHtml(initials) + '</span>';
        }

        var narrativeHtml = franchise.narrative
            ? '<div class="cfp-franchise-narrative">' + escapeHtml(franchise.narrative) + '</div>'
            : '';

        return '<div class="cfp-franchise-card" style="--owner-color:' + color + '">' +
               '<div class="cfp-franchise-header">' +
               avatarHtml +
               '<a href="/userHome?user=' + franchise.userId + '" class="cfp-franchise-name">' + escapeHtml(franchise.franchise) + '</a>' +
               '<span class="cfp-franchise-pts">' + franchise.maxPoints + ' max pts</span>' +
               '</div>' +
               '<div class="cfp-franchise-teams">' + teamsHtml + '</div>' +
               narrativeHtml +
               '</div>';
    }

    // ---- season switching -----------------------------------------------
    //
    // SEASON is the league's active season, from the server. `?season=` in the
    // URL overrides it, so a switched view is a link somebody can send. The
    // switcher only ever offers what /seasons returns — a stored twelve-team
    // bracket, or the active season served as a projection.
    var seasonList = [];
    // The phone round tab the reader picked. Kept across the live refresh,
    // which repaints the whole page; cleared when the season changes.
    var phoneRound = null;
    var viewSeason = (function () {
        try {
            var q = new URLSearchParams(window.location.search).get('season');
            if (q && /^\d{4}$/.test(q)) return q;
        } catch (e) { /* no URLSearchParams: fall through to the active season */ }
        return String(SEASON);
    })();

    function leagueCode() {
        return (typeof ccLeague !== 'undefined' && ccLeague.code()) || LEAGUE;
    }

    // Best-effort: a page with no switcher still renders its season, so a
    // failure here is not worth an error card.
    async function loadSeasons() {
        try {
            var res = await fetch('/playoffs/bracket/' + leagueCode() + '/seasons');
            if (!res.ok) return;
            var body = await res.json();
            seasonList = (body && body.seasons) || [];
            // A ?season= for a year the switcher does not offer (an unreadable
            // format, a hand-typed URL) would otherwise render one bracket with
            // no pill selected.
            if (seasonList.length && !seasonList.some(function (s) { return String(s.season) === viewSeason; })) {
                viewSeason = String(body.active || seasonList[0].season);
            }
        } catch (e) { /* leave seasonList empty; the switcher just won't draw */ }
    }

    function seasonSwitcherHtml() {
        if (seasonList.length < 2) return '';
        return '<div class="cfp-seasons" role="group" aria-label="Season">' +
            seasonList.map(function (s) {
                var on = String(s.season) === viewSeason;
                return '<button type="button" class="cfp-season-pill' + (on ? ' active' : '') + '"' +
                       ' data-season="' + s.season + '"' + (on ? ' aria-current="true"' : '') + '>' +
                       s.season + (s.projected ? '<span class="cfp-season-dot" title="Projected — the field is not set yet"></span>' : '') +
                       '</button>';
            }).join('') + '</div>';
    }

    function bindSeasonPills() {
        container.querySelectorAll('.cfp-season-pill').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var next = btn.getAttribute('data-season');
                if (next === viewSeason) return;
                viewSeason = next;
                // The live-refresh timer belongs to the season being left.
                clearTimeout(cfpTimer);
                phoneRound = null;
                try {
                    var url = new URL(window.location.href);
                    url.searchParams.set('season', next);
                    window.history.replaceState({}, '', url);
                } catch (e) { /* the switch still works without a tidy URL */ }
                container.innerHTML = '<div class="cfp-loading">Loading bracket...</div>';
                load();
            });
        });
    }

    function showPhoneRound(i) {
        var tabs = container.querySelectorAll('.cfp-round-tab');
        if (!tabs.length) return;
        phoneRound = Math.max(0, Math.min(tabs.length - 1, i));
        tabs.forEach(function (t, j) {
            t.classList.toggle('active', j === phoneRound);
            t.setAttribute('aria-selected', String(j === phoneRound));
        });
        container.querySelectorAll('.cfp-bracket-linear .cfp-round-section').forEach(function (s, j) {
            s.classList.toggle('active', j === phoneRound);
        });
    }

    function bindPhoneRounds() {
        var linear = container.querySelector('.cfp-bracket-linear');
        if (!linear) return;
        linear.querySelectorAll('.cfp-round-tab').forEach(function (t) {
            t.addEventListener('click', function () { showPhoneRound(Number(t.getAttribute('data-round-i'))); });
        });
        container.querySelectorAll('[data-jump]').forEach(function (a) {
            a.addEventListener('click', function (e) { e.preventDefault(); jumpTo(a.getAttribute('data-jump')); });
        });
        // A sideways swipe changes round; anything closer to vertical is left
        // alone so it scrolls the page.
        var x0 = null, y0 = null;
        linear.addEventListener('touchstart', function (e) {
            x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
        }, { passive: true });
        linear.addEventListener('touchend', function (e) {
            if (x0 == null) return;
            var dx = e.changedTouches[0].clientX - x0;
            var dy = e.changedTouches[0].clientY - y0;
            x0 = null;
            if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
            showPhoneRound(phoneRound + (dx < 0 ? 1 : -1));
        }, { passive: true });
    }

    async function load() {
        try {
            if (!seasonList.length) await loadSeasons();
            var res = await fetch('/playoffs/bracket/' + viewSeason + '/' + leagueCode());
            if (!res.ok) {
                var err = await res.json().catch(function () { return {}; });
                throw new Error(err.message || 'Failed to load bracket');
            }
            var data = await res.json();

            render(data);
            cfpSchedule(data);
        } catch (e) {
            // Keep the switcher on screen: a season with no bracket is the most
            // likely way to get here, and taking the pills away with it would
            // strand the reader on the year that failed.
            container.innerHTML = seasonSwitcherHtml() +
                '<div class="cfp-error">' +
                '<i class="fas fa-football-ball"></i>' +
                '<p>' + escapeHtml(e.message) + '</p>' +
                '<a href="/standings">Back to Standings</a></div>';
            bindSeasonPills();
        }
    }

    // ---- live refresh ---------------------------------------------------
    //
    // Same 30s cadence and hidden-tab rule as the league scoreboard. A bracket
    // is at most a handful of games and only ever live in late December, so the
    // timer arms only while one of them is actually in progress.
    var CFP_LIVE_MS = 30000;
    var cfpTimer = null;
    var cfpData = null;

    function cfpAnyLive(data) {
        var now = Date.now();
        return (data && data.games || []).some(function (bg) {
            var g = bg.game;
            return g && !g.completed && g.startDate && Date.parse(g.startDate) <= now;
        });
    }

    function cfpSchedule(data) {
        cfpData = data;
        clearTimeout(cfpTimer);
        if (!cfpAnyLive(data) || document.hidden) return;
        cfpTimer = setTimeout(cfpRefresh, CFP_LIVE_MS);
    }

    async function cfpRefresh() {
        // The season being viewed, not the active one: a past bracket is all
        // finals, so cfpAnyLive never arms the timer for it — but a tick already
        // queued when the reader switched away must not repaint the old season's
        // scores over the one now on screen.
        var forSeason = viewSeason;
        try {
            var res = await fetch('/playoffs/bracket/' + forSeason + '/' + leagueCode());
            if (!res.ok) throw new Error('refresh failed');
            var data = await res.json();
            if (forSeason !== viewSeason) return;

            // The bracket is a fixed-height grid of matchups, so a repaint moves
            // nothing — but put the scroll position back anyway, since the
            // franchise table underneath it does grow as games settle.
            var y = window.scrollY;
            render(data);
            window.scrollTo(0, y);

            cfpSchedule(data);
        } catch (e) {
            // A missed tick is a stale clock, not a broken bracket.
            console.error('Bracket refresh failed:', e);
            cfpTimer = setTimeout(cfpRefresh, CFP_LIVE_MS);
        }
    }

    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { clearTimeout(cfpTimer); return; }
        if (cfpAnyLive(cfpData)) cfpRefresh();
    });

    function render(data) {
        var html = '';

        // Header
        html += '<div class="cfp-header">';
        html += '<h1 class="cfp-title">College Football Playoff</h1>';
        html += '<div class="cfp-subtitle">' + data.season + ' Season';
        if (data.projected) {
            html += ' <span class="cfp-projected-badge">' +
                    '<i class="fas fa-chart-line"></i> Projected from ' + escapeHtml(data.pollSource || 'Rankings') +
                    (data.pollWeek ? ' (Week ' + data.pollWeek + ')' : '') +
                    '</span>';
        }
        html += '</div>';
        html += seasonSwitcherHtml();
        html += '</div>';

        // Sort games by round/order
        var fmt = cfpFormat(data);
        var roundOrder = { first_round: 0, second_round: 1, quarterfinal: 2, semifinal: 3, championship: 4 };
        var games = (data.games || []).slice().sort(function (a, b) {
            var rd = (roundOrder[a.round] || 0) - (roundOrder[b.round] || 0);
            return rd !== 0 ? rd : ((a.roundOrder || 0) - (b.roundOrder || 0));
        });
        var byRound = fmt.rounds.map(function (r) {
            return games.filter(function (g) { return g.round === r; });
        });

        // Bracket visualization — linear left-to-right, a column per round:
        // FR → QF → SF → Championship, with a Second Round column from 2027.
        html += '<div class="cfp-bracket-wrap">';
        html += '<div class="cfp-bracket-grid' + (fmt.rounds.length > 4 ? ' cfp-bracket-grid--5' : '') + '">';

        fmt.rounds.forEach(function (round, i) {
            var col = i + 1;
            var roundGames = byRound[i];
            html += '<div class="cfp-round-col cfp-gc-' + col + (round === 'championship' ? ' cfp-gc-champ' : '') + '">';
            html += '<div class="cfp-round-label">' + roundLabel(round) + '</div>';
            if (round === 'semifinal') {
                // The two semifinals with the CFP logo between
                if (roundGames[0]) html += matchupCard(roundGames[0], data);
                html += '<div class="cfp-logo-divider"><img src="/images/cfp.svg" alt="College Football Playoff" class="cfp-logo-img"></div>';
                if (roundGames[1]) html += matchupCard(roundGames[1], data);
            } else {
                roundGames.forEach(function (g) { html += matchupCard(g, data); });
            }
            if (round === 'championship' && data.champion) {
                var champTeam = (data.participants || []).find(function (p) { return p.teamId === data.champion.teamId; });
                if (champTeam) {
                    var champColor = colorHex(champTeam.color) || 'var(--cc-amber)';
                    html += '<div class="cfp-champion" style="--champ-color:' + champColor + '">';
                    html += '<div class="cfp-champion-crown"><i class="fas fa-crown"></i></div>';
                    html += '<img src="' + logo(champTeam.logos) + '" class="cfp-champion-logo">';
                    html += '<div class="cfp-champion-name">' + escapeHtml(champTeam.school) + '</div>';
                    html += '<div class="cfp-champion-label">National Champions</div>';
                    html += '</div>';
                }
            }
            html += '</div>';
        });

        html += '</div>'; // bracket-grid
        html += '</div>'; // bracket-wrap

        // Phones: one round at a time behind tabs, games full width (Dec 2026).
        // The grid above used to be a 620px box that scrolled both ways inside
        // the page, so a swipe that started on it never reached Playoff Stakes.
        // Here nothing scrolls sideways: up/down is always the page, and a
        // sideways swipe changes round.
        var rounds = byRound.filter(function (r) { return r.length; });
        if (phoneRound == null || phoneRound >= rounds.length) phoneRound = currentRoundIndex(rounds);

        var viewerId = (typeof userState !== 'undefined' && userState && userState.user_metadata && userState.user_metadata.metadata) ? (userState.user_metadata.metadata.userId || '') : '';
        var mine = (data.franchiseSummary || []).find(function (f) { return f.userId === viewerId; });
        var hasStakes = !!(data.franchiseSummary && data.franchiseSummary.length);

        html += '<div class="cfp-bracket-linear">';
        // Your own stakes first: it is what people would otherwise miss below.
        if (mine) {
            var outIds = {};
            (data.participants || []).forEach(function (p) { if (p.eliminatedIn) outIds[p.teamId] = true; });
            var alive = (mine.teams || []).filter(function (t) { return !outIds[t.teamId]; });
            var aliveText = alive.length
                ? alive.map(function (t) { return t.school; }).join(', ') + ' alive'
                : 'No teams left';
            var mineColor = mine.color ? colorHex(mine.color) : 'var(--cc-interactive)';
            var mineAvatar = mine.avatarUrl
                ? '<img src="' + mine.avatarUrl + '" class="cfp-mine-avatar" alt="" onerror="this.style.display=\'none\'">'
                : '<span class="cfp-mine-avatar" style="background:' + mineColor + '"></span>';
            html += '<button type="button" class="cfp-mine" data-jump=".cfp-stakes-section">' + mineAvatar +
                    '<span class="cfp-mine-text"><span class="cfp-mine-label">Your stakes</span>' +
                    '<span class="cfp-mine-alive">' + escapeHtml(aliveText) + '</span></span>' +
                    '<span class="cfp-mine-pts">' + (mine.maxPoints || 0) + '<small>max pts</small></span>' +
                    '<i class="fas fa-chevron-right" aria-hidden="true"></i></button>';
        }
        html += '<div class="cfp-round-tabs" role="tablist" aria-label="Round">';
        rounds.forEach(function (r, i) {
            var on = i === phoneRound;
            html += '<button type="button" role="tab" class="cfp-round-tab' + (on ? ' active' : '') + '" data-round-i="' + i + '"' +
                    ' aria-selected="' + on + '">' + roundTabLabel(r[0].round, fmt.rounds.length) + '</button>';
        });
        html += '</div>';
        rounds.forEach(function (roundGames, i) {
            html += '<div class="cfp-round-section' + (i === phoneRound ? ' active' : '') + '" role="tabpanel" data-round-i="' + i + '">';
            roundGames.forEach(function (g) {
                html += matchupCard(g, data);
            });
            html += '</div>';
        });
        html += '<div class="cfp-more-below">More below: ' +
                (hasStakes ? '<a href="#" data-jump=".cfp-stakes-section">Playoff Stakes</a><span class="cfp-more-dot">·</span>' : '') +
                '<a href="#" data-jump=".cfp-points-section">Points</a><span class="cfp-more-dot">·</span>' +
                '<a href="#" data-jump=".cfp-field-section">The Field</a> <i class="fas fa-arrow-down" aria-hidden="true"></i></div>';
        html += '</div>';

        // Franchise stakes section
        if (data.franchiseSummary && data.franchiseSummary.length) {
            html += '<div class="cfp-stakes-section">';
            html += '<h2 class="cfp-stakes-title"><i class="fas fa-trophy"></i> Playoff Stakes</h2>';
            // Not "if teams run the table" any more: the number now counts what
            // a franchise's teams have already banked and adds only what the
            // games still to come can pay.
            html += '<p class="cfp-stakes-subtitle">Points banked, plus the most still on the table</p>';

            var currentUserId = (typeof userState !== 'undefined' && userState && userState.user_metadata && userState.user_metadata.metadata) ? (userState.user_metadata.metadata.userId || '') : '';
            var myFranchise = data.franchiseSummary.find(function (f) { return f.userId === currentUserId; });
            var otherFranchises = data.franchiseSummary.filter(function (f) { return f.userId !== currentUserId; });

            // Desktop: all cards in one grid (always visible)
            html += '<div class="cfp-franchise-grid cfp-stakes-desktop">';
            data.franchiseSummary.forEach(function (f) { html += franchiseCard(f, data); });
            html += '</div>';

            // Mobile: user's card first, rest behind toggle
            if (myFranchise) {
                html += '<div class="cfp-stakes-mobile">';
                html += '<div class="cfp-franchise-grid">';
                html += franchiseCard(myFranchise, data);
                html += '</div>';
                html += '<div class="cfp-stakes-toggle-wrap">';
                html += '<button class="cfp-stakes-toggle" onclick="(function(btn){var sec=btn.closest(\'.cfp-stakes-mobile\').querySelector(\'.cfp-other-stakes\');var open=sec.classList.toggle(\'cfp-expanded\');btn.querySelector(\'.cfp-toggle-label\').textContent=open?\'Hide rest of league\':\'View rest of league\';btn.querySelector(\'i\').className=open?\'fas fa-chevron-up\':\'fas fa-chevron-down\';})(this)">' +
                    '<span class="cfp-toggle-label">View rest of league</span> <i class="fas fa-chevron-down"></i></button>';
                html += '</div>';
                html += '<div class="cfp-franchise-grid cfp-other-stakes">';
                otherFranchises.forEach(function (f) { html += franchiseCard(f, data); });
                html += '</div>';
                html += '</div>';
            } else {
                html += '<div class="cfp-stakes-mobile">';
                html += '<div class="cfp-franchise-grid">';
                data.franchiseSummary.forEach(function (f) { html += franchiseCard(f, data); });
                html += '</div>';
                html += '</div>';
            }

            // Undrafted teams callout
            var undrafted = (data.participants || []).filter(function (p) { return !p.owner; });
            if (undrafted.length) {
                html += '<div class="cfp-undrafted">';
                html += '<div class="cfp-undrafted-label">Undrafted Teams in the Playoff</div>';
                html += '<div class="cfp-undrafted-teams">';
                undrafted.forEach(function (p) {
                    html += '<a href="/team?team=' + p.teamId + '" class="cfp-undrafted-team">' +
                            '<img src="' + logo(p.logos) + '" class="cfp-undrafted-logo" onerror="this.style.display=\'none\'">' +
                            '<span>#' + p.seed + ' ' + escapeHtml(p.school) + '</span></a>';
                });
                html += '</div></div>';
            }

            html += '</div>';
        }

        // Points breakdown table
        html += '<div class="cfp-points-section">';
        html += '<h2 class="cfp-points-title"><i class="fas fa-calculator"></i> Points by Round</h2>';
        html += '<div class="cfp-points-table-wrap">';
        html += '<table class="cfp-points-table">';
        html += '<thead><tr><th>Round</th><th>Points</th></tr></thead><tbody>';

        var roundKeys = fmt.rounds;
        var roundNames = { first_round: 'First Round', second_round: 'Second Round', quarterfinal: 'Quarterfinal', semifinal: 'Semifinal', championship: 'Championship' };
        roundKeys.forEach(function (rk) {
            var pts = data.pointsByRound[rk];
            // Claunts pays for going out before the quarterfinals, not for
            // turning up, so it reports first_round: 0 alongside a
            // first_round_loss. The test used to be `pts == null`, which that 0
            // never satisfies — so the table printed "First Round 0" and the
            // exit value was never shown at all. With a Second Round (2027+)
            // the one exit value covers both rounds, so it is shown once.
            var early = rk === 'first_round' || rk === 'second_round';
            if (early && !pts && data.pointsByRound.first_round_loss) {
                if (rk === 'first_round') {
                    var exitLabel = fmt.rounds.indexOf('second_round') > -1 ? 'Out before the Quarterfinals' : 'First Round (exit)';
                    html += '<tr><td>' + exitLabel + '</td><td class="cfp-pts-val">' + data.pointsByRound.first_round_loss + '</td></tr>';
                }
                return;
            }
            if (pts != null) {
                var extra = '';
                if (rk === fmt.byeEntryRound && data.pointsByRound.quarterfinalByeBonus) {
                    extra = ' <span class="cfp-bye-bonus-note">(+' + data.pointsByRound.quarterfinalByeBonus + ' bye bonus for top-' + fmt.byeCount + ' seeds)</span>';
                }
                html += '<tr><td>' + roundNames[rk] + '</td><td class="cfp-pts-val">' + pts + extra + '</td></tr>';
            }
        });
        html += '</tbody></table></div></div>';

        // Seeding field table
        html += '<div class="cfp-field-section">';
        html += '<h2 class="cfp-field-title"><i class="fas fa-list-ol"></i> The Field</h2>';
        html += '<div class="cfp-field-table-wrap">';
        html += '<table class="cfp-field-table">';
        html += '<thead><tr><th></th><th>Seed</th><th>Rank</th><th>Team</th><th>Conference</th><th>Bid</th><th>Franchise</th><th>Max Pts</th></tr></thead><tbody>';

        (data.participants || []).sort(function (a, b) { return a.seed - b.seed; }).forEach(function (p) {
            var teamColor = colorHex(p.color) || 'var(--cc-muted-2)';
            // BYE, OUT and CHAMP are mutually exclusive in practice, so show the
            // one that still says something. CHAMP comes first: once a bracket
            // has been won, the winner is the only team left with no elimination
            // round, and labelling it BYE described a round it had long outlived.
            var isChampion = !!(data.champion && data.champion.teamId === p.teamId);
            var byeBadge = isChampion ? ' <span class="cfp-champ-tag">CHAMP</span>'
                : p.eliminatedIn ? ' <span class="cfp-out-tag">OUT</span>'
                : (p.firstRoundBye ? ' <span class="cfp-bye-tag">BYE</span>' : '');
            var ownerName = p.owner ? '<a href="/userHome?user=' + p.owner.userId + '" class="cfp-field-owner" style="color:' + (colorHex(p.owner.color) || 'var(--cc-interactive)') + '">' + escapeHtml(p.owner.franchise) + '</a>' : '<span class="cfp-undrafted-tag">—</span>';
            var bidLabel = p.bidType === 'auto' ? '<span class="cfp-auto-bid">Auto</span>' : '<span class="cfp-at-large">At-Large</span>';

            html += '<tr class="cfp-field-row">';
            html += '<td><a href="/team?team=' + p.teamId + '"><img src="' + logo(p.logos) + '" class="cfp-field-logo" onerror="this.style.display=\'none\'"></a></td>';
            html += '<td class="cfp-field-seed">' + p.seed + byeBadge + '</td>';
            var rankDisplay = (p.rank && p.rank <= 25) ? '#' + p.rank : '<span class="cfp-unranked">NR</span>';
            html += '<td class="cfp-field-rank">' + rankDisplay + '</td>';
            html += '<td><a href="/team?team=' + p.teamId + '" class="cfp-field-school">' + escapeHtml(p.school) + '</a></td>';
            html += '<td class="cfp-field-conf">' + escapeHtml(p.conference) + '</td>';
            html += '<td>' + bidLabel + '</td>';
            html += '<td>' + ownerName + '</td>';
            html += '<td class="cfp-field-maxpts">' + (p.maxPoints || 0) + '</td>';
            html += '</tr>';
        });
        html += '</tbody></table></div></div>';

        container.innerHTML = html;
        // Re-bound on every paint: the live refresh replaces the whole subtree,
        // so listeners attached to the previous pills are gone with it.
        bindSeasonPills();
        bindPhoneRounds();
    }

    load();

    // The league switcher's change handler lives in public/league.js, bound once
    // for every page by the navbar partial (#319). It was duplicated in eight
    // files, and none of the copies told the server.
})();
