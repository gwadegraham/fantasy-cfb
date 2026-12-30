// Jest config. Was jest.config.json — moved to JS so the testPathIgnorePatterns
// rationale below can live next to the setting it explains.
module.exports = {
    testRegex: "((\\.|/*.)(spec))\\.js?$",

    // Scoped to test DISCOVERY, not the file crawl.
    //
    // Without this, `npm test` at the repo root also runs every spec under
    // .claude/worktrees/ — i.e. whatever happens to be checked out on other
    // branches. A green run then proves nothing about this branch, and a red one
    // may be someone else's work in progress.
    //
    // `roots: ["<rootDir>/tests"]` scopes discovery too, and is the obvious
    // first thing to reach for — don't. It also stops Jest from ever seeing the
    // modules/ and routes/ files that no test imports, so instead of showing up
    // at 0% they drop out of the coverage report entirely. Measured: 64 files
    // reported before, 47 after, with identity-guard.js among the ones that
    // quietly vanished. Keep the default rootDir crawl so
    // collectCoverageFrom can still find them.
    //
    // Setting this REPLACES Jest's default of ["/node_modules/"], hence the
    // first entry.
    testPathIgnorePatterns: ["/node_modules/", "<rootDir>/.claude/worktrees/"],

    // Pins TZ before the workers fork — see the file for why the suite cannot
    // be left to inherit whatever zone the machine is in.
    globalSetup: "<rootDir>/tests/helpers/global-setup.js",

    testTimeout: 20000,
    transform: {
        "public[\\\\/].+\\.js$": "<rootDir>/tests/helpers/esm-transform.js",
        "\\.[jt]sx?$": "babel-jest"
    },
    collectCoverageFrom: [
        "modules/**/*.js",
        "routes/**/*.js",
        "*-job.js",
        "public/draft-pool-view.js",
        "public/season-of.js",
        "public/admin-clipboard.js",
        "public/standings-insights.js",
        "public/standings.js",
        "public/weekByWeek.js",
        "public/search-match.js",
        "public/sport-page.js",
        "public/team-news.js"
    ],
    coveragePathIgnorePatterns: [
        "/node_modules/",
        "/tests/"
    ],
    coverageThreshold: {
        // The Regular Season Recap. Every slide is a branch that appears only
        // when it has something to say, so a slide that silently never shows
        // (the H2H record did, before review) is a coverage drop here.
        "./modules/season-recap.js": {
            statements: 95,
            branches: 75,
            functions: 95,
            lines: 95
        },
        // The full-screen Season Recap story's data. Each slide is a null
        // branch when its data is missing, and an award's superlative is a
        // branch that must only fire for the true league best (each award's
        // wording is tested both ways). 75 branches: the rest are `|| 0` and
        // `|| []` guards on fields stored rows always carry.
        "./modules/season-story.js": {
            statements: 95,
            branches: 75,
            functions: 95,
            lines: 95
        },
        // The whole-season Season Recap: same reasoning as the Regular one.
        "./modules/full-season-recap.js": {
            statements: 95,
            branches: 78,
            functions: 95,
            lines: 95
        },
        // Best Bets ranks real-money legs for the group. The ranking rules that
        // matter most are short branches (trap removal, the no-leak SP+
        // fallback, DK excluded from its own consensus), so branches is the
        // figure that guards them.
        "./modules/best-bets.js": {
            statements: 95,
            branches: 92,
            functions: 100,
            lines: 95
        },
        // The cutover for #313. It runs once, against a live season, and its
        // failure modes are quiet — a dropped field passes verification unless
        // the guard that catches it is itself covered.
        "./modules/account-migration.js": {
            statements: 90,
            branches: 80,
            functions: 100,
            lines: 90
        },
        // Every manager read AND write in the app goes through here, and it
        // assembles one answer out of two collections. `functions: 100` is the
        // load-bearing figure: the dual-source phase left a helper reachable
        // only from the branch that was deleted, and this is what said so.
        "./modules/franchise-repo.js": {
            statements: 95,
            branches: 82,
            functions: 100,
            lines: 95
        },
        // The nightly basketball job. 95 branches rather than 100: one
        // fallback is unreachable today — resolveCurrentWeek returns a skip
        // OR a week, so the "no current week" message is defence against a
        // shape change — and deleting a real safeguard to buy a round
        // number is the wrong trade. Everything else here is covered,
        // including a league that throws and a league that throws a STRING.
        "./modules/hoops-scores-job.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // Scoring a week of basketball onto rosters (#316). It WRITES, and
        // the write is an upsert of one week — a second pass over the same
        // week is normal (a late final, a corrected roster), and appending
        // instead of replacing would double every score in the season
        // total. The refusals matter as much as the scoring: a live game
        // has points too, and a score banked at time of play is never
        // revisited.
        "./modules/hoops-scoring-pass.js": {
            statements: 100,
            // 98 rather than 100: one `|| []` guards a weeklyScore array
            // that mongoose always materialises, so it only fires for a
            // document written by some other path. Cheap insurance on the
            // value the standings read, and not worth deleting to buy a
            // round number — see the comment at the call site.
            branches: 98,
            functions: 100,
            lines: 100
        },
        // The basketball game modes (Captain, H2H). Which games and weeks
        // the modes cover and when a basketball pick locks — a wrong answer
        // here doubles a conference tournament game or locks a pick after
        // the result.
        "./modules/hoops-modes.js": {
            statements: 95,
            branches: 88,
            functions: 100,
            lines: 95
        },
        // Basketball H2H inputs + banking. Branch figure is lower because
        // most branches are `|| []` / missing-field fallbacks on lean reads.
        "./modules/hoops-h2h.js": {
            statements: 95,
            branches: 70,
            functions: 100,
            lines: 100
        },
        // The basketball H2H win bar's per-game entries (#310 PR 4). Pure.
        // A dropped entry is a side read as 0 — the 100/0 bar this replaced.
        "./modules/hoops-h2h-odds.js": {
            statements: 95,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // The basketball standings projection (#310 PR 5): per-team decided
        // state, March as a distribution, and the per-manager build. Pure.
        // A dropped line here pays a banked title twice or holds a 126-point
        // lottery ticket as cashed.
        "./modules/hoops-postseason-state.js": {
            statements: 95,
            branches: 90,
            functions: 90,
            lines: 95
        },
        "./modules/hoops-march-sim.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // Branches: `|| []` / `|| {}` fallbacks on lean reads.
        "./modules/hoops-standings-projection.js": {
            statements: 100,
            branches: 65,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-captain.js": {
            statements: 92,
            branches: 78,
            functions: 90,
            lines: 95
        },
        // The ONE write path for an H2H bonus, both sports.
        "./modules/h2h-settle.js": {
            statements: 85,
            branches: 75,
            functions: 100,
            lines: 90
        },
        // The basketball team page's data (#494). It recomputes each game's
        // quadrant the way scoring banked it, so a drift here makes the team
        // sheet and the manager's points tell two different stories. The
        // uncovered branches are `|| null` fallbacks on optional CBBD fields.
        "./modules/hoops-team-page.js": {
            statements: 98,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // The basketball game page (#503). The box batch is BILLABLE, so the
        // branches that matter are the ones that decline to call (nothing
        // final) and the ones that put a box on the right game and side.
        "./modules/hoops-box-score.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The basketball projection engine. Pure, and every consumer of it
        // (draft grades, the draft board, H2H odds, standings) reads its
        // numbers without a second check, so every line and function stays
        // covered.
        "./modules/hoops-projection.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The March estimate: same reasoning as the projection it feeds.
        "./modules/hoops-march.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // Past football seasons (2014 on): every refusal is a branch, and each
        // one is what stops a partial or wrong-season response being written.
        "./modules/football-history-backfill.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // Past NCAA tournaments for the bracket page: every refusal is a
        // branch, and each one is what stops a bad response being written.
        "./modules/hoops-ncaa-backfill.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // The projection wired for the draft board and grades (#310 PR 3):
        // which teams are the pool, which games are whose, and the frozen
        // grade input. Pure; a dropped line here is a grade that drifts.
        "./modules/hoops-draft-projection.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // TV listings for the game page (#506) and their weekly job. ONE
        // billable call a week; the branches that matter are the ones that
        // decline to call.
        "./modules/hoops-media.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // The schedule look-ahead: its branches are the skips and the
        // failures, each deciding whether a stale schedule is loud.
        // Shot charts: billable per game, so the branches that matter are the
        // ones that decide whether a call is made at all.
        "./modules/hoops-shots.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-schedule-job.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // Deletes games CBBD dropped: every refusal is a test, so full lines.
        "./modules/hoops-prune-dropped.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // ESPN tip times for games CBBD still has TBD: the branches are the
        // same-Eastern-day guard, CBBD-wins, and ESPN failing safe.
        "./modules/hoops-espn-tip-times.js": {
            statements: 94,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // ESPN's running score laid over CBBD's: the branches are ESPN never
        // finalising, never going backwards, and a failed day failing safe.
        "./modules/hoops-espn-scoreboard.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The basketball AP poll: display only, beside team names. ONE billable
        // call a day; the branches that matter are the dropped rows (receiving
        // votes, other polls) and which poll is in force on a given night.
        "./modules/hoops-ap.js": {
            statements: 95,
            branches: 80,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-ap-job.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-media-job.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // The outer net under the hoops jobs (#574): its catch is the only
        // thing between an early failure and a console line nobody reads.
        "./modules/job-guard.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // The weekly ratings snapshot (#318). CBBD keeps no ratings history,
        // so a week this job misses or mis-files can never be rebuilt. The
        // branches that matter are the skips and the failures — every one of
        // them decides whether a lost week is loud or silent.
        "./modules/hoops-ratings-job.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The official NET (#533): ncaa.com keeps no history either, and the
        // job's branches are the same kind — each decides whether a lost
        // day is loud. The parser and matcher decide whether a team is
        // ranked at all, and an unranked team grades as Q4.
        // Torvik's weekly T-Rank (the Torvik side of the blend). Same kind of
        // job as the two above: every branch decides whether a week is filed
        // under the right number, or whether a lost pull is loud.
        "./modules/hoops-torvik-job.js": {
            statements: 100,
            // The rest is run()'s defaults and the non-Error throw guards it
            // shares with the ratings job.
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-net-job.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // Style tags (#542). The tagger decides what every manager reads
        // beside a name; the job decides WHICH season's leaderboard a page
        // shows, and every branch is a skip, a fallback or a refusal.
        "./modules/hoops-style-tags.js": {
            statements: 98,
            branches: 95,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-styles-job.js": {
            statements: 98,
            branches: 88,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-styles.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // Roster turnover (#541). Which CBBD year, who counts as gone, and
        // when the job spends its two calls or refuses a response.
        "./modules/hoops-turnover.js": {
            statements: 98,
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-turnover-job.js": {
            statements: 98,
            branches: 90,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-net.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-game-page.js": {
            statements: 97,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // Who may know basketball exists. Fails closed.
        "./modules/hoops-visibility.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // Basketball live scores (#505). The scoreboard writer must never
        // store a scheduled 0-0 or walk a final back; the poller must stay
        // free when nothing is live and loud when nothing matches.
        "./modules/hoops-scoreboard.js": {
            statements: 96,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // The shared kit behind every sport page (#506): escaping, dates,
        // name fitting and the load/error path all four pages lean on.
        "./public/sport-page.js": {
            statements: 98,
            branches: 84,
            functions: 96,
            lines: 100
        },
        // The gamecast's play log: one shape from ESPN (live) and CBBD
        // (stored), and the team fouls behind the scoreboard's bonus line.
        "./modules/hoops-play-log.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // ESPN live, CBBD's stored log once final, ESPN only inside the lookback.
        "./modules/hoops-gamecast.js": {
            statements: 97,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // ESPN's game summary (live box + shots), shared by both sports:
        // never throws, and viewers of one game share one call per window.
        "./modules/espn-summary.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // ESPN's live football box in CFBD's shapes, pinned to a real game.
        // The branch floor is the feed's missing-field guards.
        "./modules/cfb-espn-live.js": {
            statements: 96,
            branches: 75,
            functions: 100,
            lines: 100
        },
        // ESPN's basketball lines in CBBD's shapes, pinned to a real game.
        "./modules/hoops-espn-live.js": {
            statements: 98,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // A team's ESPN headlines: the roundup filter, the cache, and never
        // throwing for ESPN. The feed is undocumented, so its failure paths
        // are the ones that matter.
        "./modules/team-news.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The News tab and the next game's preview row, on both team pages.
        "./public/team-news.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // The football game page's fantasy read (#506 Phase 3): which owner,
        // what was banked, and what a win would pay. Small and pure, so all of it.
        "./modules/game-fantasy.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-live-poll.js": {
            statements: 98,
            branches: 84,
            functions: 100,
            lines: 100
        },
        // The nightly stats import (#494) and its job. Two billable calls a
        // night; the job's skips are what keep the off-season free.
        "./modules/hoops-stats.js": {
            statements: 98,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // Jersey numbers (once a season). /teams/roster is billable, so the
        // branches that matter are the skips that keep it to one call.
        "./modules/hoops-roster.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        "./modules/hoops-stats-job.js": {
            statements: 100,
            branches: 80,
            functions: 100,
            lines: 100
        },
        // What a team was RANKED when a game was played (#316). Every
        // quadrant is a rank threshold and every score is banked at time of
        // play, so a rank that is wrong on the night is wrong forever. The
        // soft paths are the dangerous ones: a missed weekly refresh falls
        // back to the last week that has one, and a team only one source
        // knows is kept rather than dropped.
        "./modules/hoops-ranks.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // The basketball condition vocabulary (#316). Its defining risk is a
        // detector that reads a game shape nobody has seen yet — the 2027
        // ingest has no postseason, no seeds and an empty `tournament`
        // field — so the branches that REFUSE to recognise a round matter as
        // much as the ones that do. gameType 'TRNMNT' is 107 November
        // exhibitions, not the NCAA tournament.
        "./modules/hoops-detectors.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // What a new draft starts at, per sport (#320). Tiny, and the
        // numbers in it are the output of a measurement rather than a
        // preference — so the thing worth pinning is that they reach a new
        // draft and never overwrite an existing one.
        "./modules/draft-defaults.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // The basketball scoring table (#316). Pure, and the one place a
        // band edge can be wrong by one — which is invisible in a spot check
        // and permanently mis-banks every game on that line, because
        // quadrants are banked at TIME OF PLAY and never recomputed.
        "./modules/hoops-quadrants.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // Which leagues the app knows about. It replaced a map over a
        // hardcoded array that silently DROPPED any league existing only in
        // the database — the failure mode was a league with no name, no
        // switcher entry and no code an Admin could select, and nothing about
        // it looked broken. Every branch here is a fallback for a document
        // shape the real collection actually has (no `sport`, written before
        // #312 added it), so the soft paths are the ones that must stay
        // covered.
        "./modules/league-catalog.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // Which league the viewer is LOOKING AT (#319). The cookie behind it is
        // client-supplied, so every path that decides whether to honour it is
        // security-relevant, and all of them fail SOFT — an unrecognised league
        // is ignored rather than refused. A guard that stopped checking would
        // therefore pass every smoke test while handing one league's members
        // the other league's manager list. `functions: 100` because the module
        // is four small functions and an uncalled one means a caller was missed.
        "./modules/league-selection.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // The two middlewares that decide whether anyone gets into the app at
        // all, and the only reads whose failure mode is a lockout rather than a
        // wrong number. Both fail OPEN in every ambiguous case, which means the
        // safe-looking paths are the ones that have to stay covered: a guard
        // that silently stopped comparing would pass every smoke test.
        // identity-guard was at 57/50/60/66 before #313 phase 2 put a ratchet
        // on it.
        "./modules/identity-guard.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 95
        },
        // (invite-bind already has a ratchet further down, and a stricter one —
        // branches 90. A second entry here was silently overridden by it, since
        // the later key wins in an object literal, so it was a threshold that
        // looked like a promise and enforced nothing.)
        // Every basketball week number in the app comes from here, and CBBD
        // gives no week field to check against — a wrong bucket silently scores
        // the wrong slate with nothing to compare it to. The Eastern bucketing
        // and the DST arithmetic are the two properties that fail quietly.
        "./modules/hoops-calendar.js": {
            statements: 95,
            branches: 90,
            functions: 100,
            lines: 95
        },
        // The second module in this app that spends against a billable API, and
        // it fails in the direction of spending money: an unbounded range loops
        // until it reaches the end date, and the 3,000-record cap returns a
        // short answer with no error. A review measured the first version of
        // this file at 12% — every route test stubbed it — so the paging, the
        // cap detection and the error typing had no coverage at all.
        "./modules/cbbd-client.js": {
            statements: 95,
            branches: 87,
            functions: 85,
            lines: 95
        },
        // What 94 call sites now route through for "what season is it?", and it
        // fails soft by design (an unprimed cache answers from process.env.YEAR),
        // so the fallback paths have to stay covered or a regression is silent.
        // Two roster storage shapes, one answer. Its failure mode is a roster
        // that comes back EMPTY or describing the wrong season — both of which
        // render perfectly well, so every branch has to be exercised.
        "./modules/roster-teams.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // The draft pool's failure mode is a list that renders, drafts, and is
        // missing the teams anyone wanted — so every refusal path has to be
        // exercised, not just the happy one.
        "./modules/draft-pool.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // The draft pool is ranked entirely from this module's output, and its
        // failure mode is a team quietly absent from the pool rather than an
        // error. 100% is affordable — it is pure, and it has no I/O.
        "./modules/torvik-pool.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // The shared Torvik import (#544): the checks, the write and the lock
        // that the CLI and the admin card both run. A refusal path nobody
        // exercises is how a corrupt paste ranks a draft.
        "./modules/torvik-import.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        "./modules/active-season.js": {
            statements: 90,
            branches: 85,
            functions: 100,
            lines: 90
        },
        // Pure lookup module, and the thing 35 call sites now route through —
        // the uncovered line is the UMD browser branch, unreachable under CJS.
        "./public/season-of.js": {
            statements: 95,
            branches: 90,
            functions: 100,
            lines: 94
        },
        // The admin Clipboard's phase and checklist rules. The phase picks
        // the whole list and the role split decides who sees a button, so
        // both are pinned here; the one uncovered line is the UMD browser
        // branch, unreachable under CJS.
        "./public/admin-clipboard.js": {
            statements: 97,
            branches: 96,
            functions: 100,
            lines: 98
        },
        "./modules/scoring-detectors.js": {
            statements: 95,
            branches: 90,
            functions: 100,
            lines: 95
        },
        "./modules/draft-grades.js": {
            statements: 90,
            branches: 70,
            functions: 95,
            lines: 95
        },
        // Pure normalizer for the CFP bracket. It decides which postseason round
        // a game is — and refuses brackets whose two bye signals disagree — so
        // every branch, including the refusals, is held to the pure-module bar.
        "./modules/cfp-bracket.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        "./modules/h2h.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./modules/season-readiness.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./modules/roster-correction.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./modules/draft-call-link.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/audit-log.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        "./modules/internal-api.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/http-errors.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        "./modules/invite-token.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // The bind middleware writes to Auth0 and to Mongo, and its refusal
        // branches are the security properties (single-use, email-gated), so it
        // is held to the same bar as the pure modules despite doing I/O.
        "./modules/invite-bind.js": {
            statements: 95,
            branches: 90,
            functions: 100,
            lines: 95
        },
        "./modules/auth-sub-backfill.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/auth0-management.js": {
            statements: 90,
            branches: 80,
            functions: 100,
            lines: 100
        },
        "./modules/env-num.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        // Shapes the play-by-play log. It decides what counts as a scoring
        // play — by score delta, not by matching CFBD's play-type vocabulary —
        // and a wrong answer there is a silently wrong log, so it's held to the
        // pure-module bar.
        "./modules/play-by-play.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // The only billable live endpoint. Its cache and its "is this final"
        // check are what keep a game detail page from costing a call per view,
        // and both fail silently in the direction of spending money — a TTL
        // that never hits just looks like a working page. Held to the
        // pure-module bar.
        "./modules/live-plays.js": {
            statements: 95,
            branches: 90,
            functions: 90,
            lines: 95
        },
        // Debounce timing for the live poller's post-completion work. The
        // rules decide how much billable CFBD work a fast poll cadence costs,
        // and getting them wrong is invisible in the UI (finals just settle
        // late, or never), so the pure module is held to the pure-module bar.
        "./modules/completion-flush.js": {
            statements: 100,
            branches: 85,
            functions: 100,
            lines: 100
        },
        // Decides whether a manager's phone buzzes. Every rule in it fails
        // SILENTLY in production — a bad edge either spams a lock screen for a
        // whole Saturday or says nothing at all, and neither shows up in a log
        // or in the UI. Held to the pure-module bar. Not 100 branches: the two
        // uncovered are defensive `|| []` guards on fields the schema requires.
        "./modules/score-events.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        "./modules/alert-card.js": {
            statements: 100,
            branches: 90,
            functions: 100,
            lines: 100
        },
        // Names a player on a lock screen from free text, so every way of NOT
        // being sure has to stay covered.
        "./modules/play-text.js": {
            statements: 100,
            branches: 95,
            functions: 100,
            lines: 100
        },
        // Validates a client-supplied push endpoint that the dyno will later
        // make outbound requests to on every scoring tick, so the https check
        // and the length caps are security properties rather than formatting.
        "./modules/push-subscription.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./modules/job-runs-util.js": {
            statements: 100,
            branches: 100,
            functions: 100,
            lines: 100
        },
        "./update-enrichment-job.js": {
            statements: 80,
            branches: 60,
            functions: 60,
            lines: 90
        },
        "./modules/hall-of-fame.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 100
        },
        "./public/standings-insights.js": {
            statements: 95,
            branches: 95,
            functions: 100,
            lines: 100
        },
        "./public/standings.js": {
            statements: 95,
            branches: 80,
            functions: 95,
            lines: 98
        },
        "./public/weekByWeek.js": {
            statements: 90,
            branches: 75,
            functions: 100,
            lines: 100
        },
        // Pure ranking for the search palette. It decides which of two schools
        // sharing a prefix is the one you meant — Arkansas vs Arkansas State —
        // so it's held to the pure-module bar. Not 100: the UMD browser-global
        // line can't run under Node's require.
        "./public/search-match.js": {
            statements: 95,
            branches: 85,
            functions: 100,
            lines: 95
        }
    }
};
