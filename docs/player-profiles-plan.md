# Player profile pages — plan

Read on main @ 1e58d9d, 17 Dec 2026, which is also when the APIs were probed.
Probing cost 8 billable calls: CFBD `/roster` ×4, CBBD `/teams/roster` ×3, CBBD `/stats/player/season` ×1.

## Decisions (Graham, 17 Dec 2026)

1. **Headshots:** link straight to ESPN's image CDN, the same way team logos already load.
2. **Football game log:** store CFBD's per-game lines, taken from the `/games/players` payload we already download. No ESPN game log.
3. **Where headshots appear:** the player page, and the leaders lists:
   - Football: the team page's **Season leaders** card.
   - Basketball: the team page's **Rotation** card. Its PPG/RPG/APG leader marks make it the basketball leaders list.
4. **Seasons:** each player's **full career**.
5. **Transfers:** players change schools often, so the page must handle a career spread across several teams.

## Headshots

- **URL:** `https://a.espncdn.com/i/headshots/{college-football|mens-college-basketball}/players/full/{espnId}.png`.
  That's a 600×436 PNG of about 200 KB. A 9 KB thumbnail comes from `https://a.espncdn.com/combiner/i?img=/i/headshots/.../{espnId}.png&w=96&h=70&scale=crop`.
- **Football:** CFBD's player id **is** the ESPN id. Ohio State matched on 119 of 119 players.
- **Basketball:** CBBD's `athleteId` is not the ESPN id, but CBBD's `sourceId` is (Duke: 15 of 15). On 2026–27 rosters, `sourceId` is present on all 5,583 players, with no duplicates.
  `/stats/player/season` sends the same value as `athleteSourceId`.
- **Coverage:**
  - Ohio State 100/100, Kent State 99/100, Duke 15/15, UMBC 15/15. Every image is a different, real photo.
  - Departed players keep their photo: Haskins (2018) still returns a 200.
- **Missing photo:** returns a 404, not a silhouette. The page shows initials instead.
- **Access:** no key needed. The CDN sends `Access-Control-Allow-Origin: *`, and a `campusclash.io` Referer gets a 200.
- **One helper for every image:** `ccHeadshot(sport, espnId, size)`. If ESPN ever blocks hotlinking, the fix is a cached proxy, made in that one file.

## Transfers: measured

Compared year-wide rosters, 2025 to 2026 for football and 2026 to 2027 for basketball:

| | Football (FBS) | Basketball (D-I) |
|---|---|---|
| Returning players who **changed school** | 2,427 of 10,373 (**23%**) | 1,702 of 3,557 (**48%**) |
| Does the player's id follow them? | **Yes**. Same id at the new school | **Yes**. Same `athleteId`, same `sourceId` |
| Id splits (same person given a new id) | **About 11 a year**, about 0.5% of moves. Example: Mark-Anthony Scott Jr., Buffalo #5168829 → Buffalo #5082941. ESPN's old id no longer resolves | None found |
| Career length the API gives | Not given. CFBD's class field is junk: in 2026, 15,804 of 15,814 rows say `year: 1` | `startSeason` / `endSeason` on every roster row. Current players started as early as 2022 |
| How far back data goes | `/roster` 2018 ✓ (Ohio State: 119 rows, ESPN ids) | `/stats/player/season` 2019 ✓ (Duke: 14 rows, `athleteSourceId`) |

What this means for the design:

- **One player is one id for life.** Every row is keyed by **(season, player, team)**, not by (season, player). That way a mid-season move (basketball January transfers) produces two rows instead of one overwriting the other.
- **Football id splits get merged automatically,** with a strict rule. All four must hold:
  1. Same normalized name.
  2. Same hometown city and state.
  3. The old id has **no** row in the new season.
  4. The new id has **no** row in the old season.

  The merged player keeps the newest id. The old id is stored in `aliases`, and `/player/<oldId>` redirects.
  Check against the five cases sampled: four were true splits, and the rule merges all four. The fifth (Darius Johnson) still had his old id on the 2026 roster, so the rule correctly leaves him alone.
- **Never show "Senior" or "Junior".** Football has no usable class field, and redshirts make a guessed class wrong. Show what we can count instead: **"4th season · 2nd school"**, taken from the career rows (basketball can also use `startSeason`).

## What the page shows

Mobile first, at 375 px.

1. **Hero**
   - Headshot (newest id), name, number, position, height and weight, hometown.
   - Current school: logo and name.
   - **Team trail:** small logos in order with their years, e.g. `UCLA '23–'24 → Penn State '25–'26`. Each logo links to that team's page **for that season** (both team pages already accept `?season=`).
   - "4th season · 2nd school".
   - Fantasy line: "Penn State is on **Graham**'s roster" for the league being viewed.
2. **Season tiles:** the current season, chosen by position.
   - Football: QB passing, RB rushing, WR/TE receiving, defense tackles/sacks/INT, K field goals.
   - Basketball: PPG / RPG / APG, TS%, usage, MPG.
3. **Career table:** one row per season per school.
   - School logo, jersey (numbers change with schools), games played, and the key stats.
   - A **"Transferred"** divider wherever the school changes.
   - A **subtotal row per school** when there are two or more schools, then a **career total**.
   - For seasons the league played: an **"Owned by"** column showing who had his school that year. It reuses the team page's whose-roster lookup.
4. **Game log**
   - Season pills, one per career season, each showing that season's school logo. The latest season is selected by default.
   - Each row: date, opponent, result, stat line. Rows link to the game page.
   - In a two-school season, each row shows which school the player was on.
5. **Recruiting:** stars and national rank, when CFBD or CBBD has a match.
6. **Later (basketball):** a season shot chart, from `hoopsshots` by `athleteId`.

No data-source notes anywhere in the UI.

## Data model

Separate collections per sport, following the Hardwood layout rule. Football and basketball use the same pattern.

| Football | Basketball | One document is | Key |
|---|---|---|---|
| `players` | `hoopsplayers` | One person: name, ESPN id, `aliases`, recruiting, latest school | `id` |
| `playerseasons` | `hoopsplayerseasons` | One season at one school: bio (jersey, position, height, weight) plus the season stat line | (season, playerId, teamId) |
| `playergames` | `hoopsplayergames` | One player's line in one game | (gameId, playerId) |

Each collection also needs an index on `(playerId, season)`, because that's how the page queries.

Game lines live in their own collection rather than on `Game.playerStats`. That keeps game documents small: the Atlas finding was that query time tracks bytes returned. Box score pages don't change.

**Who writes what:**

| | Current season (ongoing) | Past seasons (one-time backfill) |
|---|---|---|
| Football bio rows | `/roster?year=&classification=fbs`, weekly: **1 call a week** | 1 call a season |
| Football season lines | The weekly `/stats/player/season` call we already make: **0 new calls** | 1 call a season |
| Football game lines | The `/games/players` payload we already fetch when games complete: **0 new calls** | About 20 calls a season (one per week) |
| Basketball bio rows | The once-a-season `/teams/roster` import, which now also keeps `sourceId` and bio fields: **0 new calls** | 1 call a season |
| Basketball season lines | The `/stats/player/season` import we already run: **0 new calls** | 1 call a season |
| Basketball game lines | The nightly box batch's `/games/players` payload: **0 new calls** | About 5 calls a season. Paged by date, because `/games/players` stops at 3,000 rows |
| Recruiting | — | Football classes 2017–26 (10 calls). Basketball classes 2018–26 (9 calls) |

**Backfill window:**
- Football 2018–2025: covers anyone who played in the league's first season (2023), including 6th-year players.
- Basketball 2019–2026: covers the stored past seasons (2024–26).

The backfill follows `hoops:ncaa-backfill`: it's a script, it refuses the active season, and each part skips once it's stored in full, so re-runs are free.

**Cost:**
- About 250 billable calls, one time. That's under 1% of one month's 30k.
- Ongoing: about 1 call a week.
- Headshots cost no API calls.

## Storage: confirm before running the prod backfill

These are estimates, not measurements:

| Collection | Size |
|---|---|
| Season rows | About 50 MB (football about 16k players × 9 seasons, basketball about 5.6k × 8) |
| Football game lines | About 8 MB a season |
| Basketball game lines | About 19 MB a season |
| **Total, full career** | **About 265 MB per database** |

The dev database is 68 MB today. Dev and prod share one cluster, so running `sync:dev` doubles this.

The Atlas tier hasn't been recorded since it left M0. **Confirm it has room before the prod backfill.**
The backfill script should print the bytes actually written after its first season, so this estimate gets replaced by a real number before it continues.

## PR breakdown

| # | PR | What changes | Size |
|---|---|---|---|
| 1 | **Keep the ids** (no UI) | Add `id` to `Game.playerStats` rows. Keep `playerId` on football leaders. Keep `sourceId` and bio fields on `HoopsRoster`, and keep players without a number. Keep `athleteSourceId` on basketball stats. Map basketball live `espnId` → `athleteId`. Add the `ccHeadshot` helper. | 2–3 h |
| 2 | **Football career store** | The three collections, written by the existing jobs. The id-split merge rule. Backfill script for 2018–25 and recruiting. | 4–5 h |
| 3 | **Basketball career store** | The same, for basketball. Backfill script for 2019–26 and recruiting. | 3–4 h |
| 4 | **Football player page** | `GET /players/:id` and `/player/:id`. A shared `player-kit.js` with the hero, team trail, career table and game log. Alias redirect. | 4 h |
| 5 | **Basketball player page** | `GET /hoops/players/:id` and `/hoops/player/:id`, using the same kit. | 2–3 h |
| 6 | **Links and leaders headshots** | Player names become links on box scores, live boxes, leaders, Rotation, the shot chart and the gamecast. Headshots in Season leaders and Rotation: **mockup first**, because Rotation is already tight at 375 px. | 2–3 h |

**Total:** about 3 days of work.

**Order:** PR 1 first. Then PRs 2 and 3 can run in parallel, then 4 and 5. A 375 px mockup of the player page, including a two-school career, comes before PR 4.

## Risks

- **ESPN images are unofficial.** It's the same exposure as the team logos we already show, and initials cover a missing photo.
- **Football id splits** that the strict rule misses will appear as two players. That's under 0.5% of moves. The rule logs every merge it makes, so they can be checked.
- **Football names on games from before PR 1** stay unlinked until the backfill writes their ids into `playergames`.
- **Storage:** see the section above.
