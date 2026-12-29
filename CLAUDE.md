# Campus Clash

Season-long fantasy college football, plus basketball ("hoops"). Node 20,
Express, EJS, Mongoose, Socket.IO, Auth0. Client code is plain JS and CSS in
`public/`. Setup, auth, invites and scheduled jobs are covered in `README.md`.

## Commands

- One test file: `npm test -- tests/Scoring.spec.js`
- One test by name: `npm test -- tests/Scoring.spec.js -t "part of the name"`
- Full suite, as CI runs it: `npm test -- --coverage`
- Dev server: `npm run devStart` (port 3000)

While working, run only the spec files for what you changed. Run the full suite
once, before a PR. CI enforces per-file coverage floors set in `jest.config.js`.

## Where things are

- `server.js`: app wiring, middleware order, page routes
- `routes/`: JSON API routers
- `modules/`: business logic, API clients, job bodies
- `models/`: Mongoose schemas
- `views/*.ejs`: pages, usually paired with same-named files in `public/`
- `*-job.js` in the root, `modules/*-job.js`: scheduled jobs
- `tests/*.spec.js`, with captured API responses in `tests/fixtures/`
- Basketball files are prefixed `hoops`

## Rules that are easy to break

- Season: use `modules/active-season.js` (`activeSeason(sport)`,
  `seasonForLeague(code)`), not `process.env.YEAR`. Both sports' seasons overlap.
- Managers: all reads and writes go through `modules/franchise-repo.js`.
- Leagues have their own scoring rules. Resolve them through
  `modules/scoring-defaults.js`; don't hardcode point values.
- `modules/hoops-visibility.js` decides who can see basketball. It fails closed.
- Some CBBD calls are billable. Don't add calls or run backfill scripts without asking.
- `npm run sync:dev` drops and replaces the dev database. Never run it unasked.
- `auth/login.html` is hosted by Auth0, so edits must be pasted there by hand.

## Large files: search first, then read only the lines you need

- `tests/Scoring.spec.js` (790 KB), `tests/StandingsPage.spec.js`
- `public/userHome.js`, `public/admin.js`, `public/standings.js`
- `views/gameDetail.ejs`, `routes/standings.js`, `routes/users.js`
- Skip unless needed: `package-lock.json`, `tests/fixtures/`, `design/mascots/`

## Read only when relevant

- Changing seasons: `docs/season-flip-runbook.md`
- iOS app: `docs/ios-app-handoff.md`
- Visual design: `Branding Guide.md`
