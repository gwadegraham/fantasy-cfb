// The basketball team page's data (#494): modules/hoops-team-page.js, the
// GET /hoops/teams/:id/page route over it, and the nightly stats import.
//
// The interesting behaviour is the quadrant each game carries — it must be
// the one the scoring engine BANKED (the opponent's rank in that week,
// crossed with the venue), or the team sheet and the manager's points tell
// two different stories.

const express = require('express');
const request = require('supertest');
const { useMongo } = require('./helpers/mongo');
const teamPage = require('../modules/hoops-team-page');
const hoopsStats = require('../modules/hoops-stats');
const statsJob = require('../modules/hoops-stats-job');
const cbbd = require('../modules/cbbd-client');
const jobLogger = require('../modules/job-logger');
const jobMailer = require('../modules/job-mailer');
const leagueSelection = require('../modules/league-selection');
const HoopsGame = require('../models/hoopsGame');
const HoopsTeam = require('../models/hoopsTeam');
const HoopsApRank = require('../models/hoopsApRank');
const HoopsTorvikRank = require('../models/hoopsTorvikRank');
const HoopsTeamStats = require('../models/hoopsTeamStats');
const Franchise = require('../models/franchise');
const Account = require('../models/account');
const League = require('../models/league');
const SportSeason = require('../models/sportSeason');
const ScoringConfig = require('../models/scoringConfig');
const seasons = require('../modules/active-season');

useMongo();

const LEAGUE = 'hoops-league';
const SEASON = 2027;

// Duke (1) and three opponents. Florida is #4, so a road win there is Q1;
// Army is #358, Q4 anywhere. UNC shares Duke's conference.
const TEAMS = [
    { id: 1, school: 'Duke', conference: 'ACC', color: '#013088', logos: ['https://x/duke.png'],
        preseason: { rank: 1, adjOE: 120, adjDE: 90, barthag: 0.96, projectedRecord: '26-6' } },
    { id: 2, school: 'Florida', abbreviation: 'FLA', conference: 'SEC', preseason: { rank: 4, adjOE: 118, adjDE: 92 } },
    { id: 3, school: 'Army', conference: 'Patriot', preseason: { rank: 358, adjOE: 95, adjDE: 110 } },
    { id: 4, school: 'North Carolina', conference: 'ACC', preseason: { rank: 44, adjOE: 121, adjDE: 100 } }
];

const game = (id, week, homeId, awayId, o = {}) => Object.assign({
    id, season: SEASON, week, seasonType: 'regular', status: 'final',
    startDate: new Date(Date.UTC(2026, 10, 3 + week * 7)),
    homeTeamId: homeId, awayTeamId: awayId, homePoints: 80, awayPoints: 70,
    neutralSite: false, conferenceGame: false
}, o);

beforeEach(async () => {
    teamPage.clearRankCache();
    await League.create({ code: LEAGUE, name: 'Hardwood Heroes', sport: 'basketball' });
    await SportSeason.create([
        { sport: 'football', season: 2026, status: 'in-season' },
        { sport: 'basketball', season: SEASON, status: 'in-season' }
    ]);
    await seasons.prime();
    await HoopsTeam.create(TEAMS.map(t => Object.assign({ season: SEASON }, t)));
});
afterEach(() => { seasons._reset(); jest.restoreAllMocks(); });

async function owner(teamIds, weeklyScore = []) {
    const a = await Account.create({ firstName: 'Garrett', lastName: 'G', email: 'g@example.invalid' });
    await Franchise.create({
        accountId: a._id, league: LEAGUE,
        seasons: [{ season: SEASON, franchiseName: 'Hoop Dreams',
            teamRefs: teamIds.map(id => ({ id, sport: 'basketball' })), weeklyScore }]
    });
}

describe('build', () => {
    test('each game carries the quadrant scoring banked: that week\'s rank, crossed with the venue', async () => {
        await HoopsGame.create([
            game(10, 1, 2, 1, { homePoints: 62, awayPoints: 74 }),   // Duke WINS AT #4 Florida: road Q1
            game(11, 1, 1, 3),                                         // Duke hosts #358 Army: Q4
            game(12, 2, 1, 2, { neutralSite: true })                   // neutral vs #4: Q1
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        const byId = Object.fromEntries(p.games.map(g => [g.id, g]));
        expect(byId[10]).toMatchObject({ venue: 'away', quadrant: 1, us: 74, them: 62, final: true });
        expect(byId[10].opponent).toMatchObject({ id: 2, school: 'Florida', abbreviation: 'FLA', quadrantRank: 4, rank: null, hasPage: true });
        expect(byId[11]).toMatchObject({ venue: 'home', quadrant: 4 });
        expect(byId[12]).toMatchObject({ venue: 'neutral', quadrant: 1 });
    });

    // Beside the name: the AP poll in force at tip-off (display only). The
    // quadrant still grades on the T-Rank, carried as quadrantRank.
    test('a failed AP read costs the numbers, not the page', async () => {
        await HoopsGame.create(game(10, 1, 2, 1, { homePoints: 62, awayPoints: 74 }));
        jest.spyOn(require('../modules/hoops-ap'), 'cachedPolls').mockRejectedValue(new Error('db down'));
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.games[0].opponent).toMatchObject({ rank: null, quadrantRank: 4 });
        expect(p.games[0].quadrant).toBe(1);
    });

    // #639: the team's OWN AP rank today, for the chip beside T-Rank — the
    // ESPN preview says "No. 15", and the header said only "T-Rank #8".
    test('the team carries its own AP rank today, or null outside the poll', async () => {
        await HoopsGame.create(game(10, 1, 2, 1));
        jest.spyOn(require('../modules/hoops-ap'), 'cachedPolls').mockResolvedValue([
            { at: Date.parse('2026-10-01T00:00:00Z'), ranks: { 1: 9 } },
            { at: Date.parse('2026-10-20T00:00:00Z'), ranks: { 1: 15, 2: 3 } },
            { at: Date.parse('2099-01-01T00:00:00Z'), ranks: { 1: 1 } }
        ]);
        expect((await teamPage.build(1, { season: SEASON })).apRank).toBe(15);
        expect((await teamPage.build(3, { season: SEASON })).apRank).toBeNull();
    });

    test('the opponent shows its AP rank at tip-off; the quadrant keeps the scoring rank', async () => {
        await HoopsGame.create([
            game(10, 1, 2, 1, { homePoints: 62, awayPoints: 74 }),   // 10 Nov 2026
            game(12, 2, 1, 2, { neutralSite: true }),                 // 17 Nov 2026
            game(11, 1, 1, 3)                                          // Army at Duke
        ]);
        const poll = (week, day, rank) => ({ season: SEASON, seasonType: 'regular', week, pollDate: new Date(Date.UTC(2026, 10, day)), teamId: 2, rank });
        // Army (T-Rank #358, a home Q4) sits #2 in the AP: the quadrant must
        // stay Q4 — AP is display only, never graded on.
        await HoopsApRank.create([poll(1, 9, 11), poll(2, 16, 6),
            Object.assign(poll(1, 9, 2), { teamId: 3 })]);
        const p = await teamPage.build(1, { season: SEASON });
        const byId = Object.fromEntries(p.games.map(g => [g.id, g]));
        expect(byId[10].opponent).toMatchObject({ rank: 11, quadrantRank: 4 });
        expect(byId[12].opponent).toMatchObject({ rank: 6, quadrantRank: 4 });
        expect(byId[11].opponent).toMatchObject({ rank: 2, quadrantRank: 358 });
        expect(byId[11].quadrant).toBe(4);
        expect(byId[10].quadrant).toBe(1);
    });

    test('rank is the opponent\'s in THAT week — a team that has since fallen keeps its banked quadrant', async () => {
        const HoopsRating = require('../models/hoopsRating');
        // Florida is #4 preseason but a dreadful #300 by the live week-9
        // rating. Week 1 must still read the preseason rank.
        await HoopsRating.create([
            ...TEAMS.map(t => ({ season: SEASON, week: 9, teamId: t.id, rank: t.id === 2 ? 300 : t.preseason.rank, source: 'cbbd-adjusted' }))
        ]);
        await HoopsGame.create([game(10, 1, 2, 1, { homePoints: 62, awayPoints: 74 })]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.games[0].quadrant).toBe(1);
    });

    test('a 2026-27 play-in game reads Opening Round in the schedule, whatever the feed calls it', async () => {
        await HoopsGame.create([game(10, 1, 2, 1, { seasonType: 'postseason', tournament: 'NCAA', gameNotes: "NCAA Men's Basketball Championship - First Four" })]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.games[0].notes).toBe("NCAA Men's Basketball Championship - Opening Round");
    });

    test('the official NET (#533): the newest snapshot on file, null before it publishes', async () => {
        const HoopsNetRank = require('../models/hoopsNetRank');
        expect((await teamPage.build(1, { season: SEASON })).net).toBeNull();
        teamPage.clearRankCache();   // drops the cached NET too
        const q = (w, l) => ({ w, l });
        await HoopsNetRank.create([
            { season: SEASON, week: 6, teamId: 1, rank: 9 },
            { season: SEASON, week: 7, teamId: 1, rank: 3, record: q(9, 1), quad1: q(3, 1), quad2: q(2, 0), quad3: q(1, 0), quad4: q(3, 0),
                throughGames: new Date('2026-12-09T00:00:00Z') },
            { season: SEASON, week: 7, teamId: 2, rank: 20 },
            { season: SEASON, week: 7, teamId: 3, rank: 300 },
            { season: SEASON, week: 7, teamId: 4, rank: 40 }
        ]);
        expect((await teamPage.build(1, { season: SEASON })).net).toEqual({
            rank: 3, record: q(9, 1), quads: [q(3, 1), q(2, 0), q(1, 0), q(3, 0)], throughGames: new Date('2026-12-09T00:00:00Z')
        });
    });

    // Style tags (#542): the team's own, with the leaderboard they came from.
    test('style tags: the team\'s own, labelled with their season; null when it has none', async () => {
        const HoopsTeamStyle = require('../models/hoopsTeamStyle');
        expect((await teamPage.build(1, { season: SEASON })).style).toBeNull();
        await HoopsTeamStyle.create([
            { season: SEASON, teamId: 1, fromSeason: 2026, fetchedAt: new Date(),
                tags: [{ key: 'rim', label: 'Rim attackers', detail: 'Top 12% in shots at the rim', share: 0.12 }] },
            { season: SEASON, teamId: 2, fromSeason: 2026, fetchedAt: new Date(),
                tags: [{ key: 'fast', label: 'Fast pace', share: 0.01 }] },
            { season: SEASON, teamId: 3, fromSeason: 2026, fetchedAt: new Date(), tags: [] }
        ]);
        expect((await teamPage.build(1, { season: SEASON })).style).toEqual({
            tags: [{ key: 'rim', label: 'Rim attackers', detail: 'Top 12% in shots at the rim' }],
            fromSeason: 2026, label: '2025–26', lastSeason: true
        });
        expect((await teamPage.build(3, { season: SEASON })).style).toBeNull();
    });

    // Roster turnover (#541): the team's own, names included.
    test('roster turnover: the team\'s own with its names, labelled with its offseason; null when none is stored', async () => {
        const HoopsTeamTurnover = require('../models/hoopsTeamTurnover');
        expect((await teamPage.build(1, { season: SEASON })).turnover).toBeNull();
        const at = new Date('2026-10-14T12:00:00Z');
        const side = (count) => ({ count, topStars: 0, avgRating: null });
        await HoopsTeamTurnover.create([
            { season: SEASON, teamId: 1, fromYear: SEASON - 1, fetchedAt: at, in: side(1), out: side(0), classRank: 3, classRating: 60,
                arrivals: [{ name: 'Al Pha', position: 'G', stars: 4, rating: 0.95, teamId: 2, school: 'Two' }] },
            { season: SEASON, teamId: 2, fromYear: SEASON - 1, fetchedAt: at, in: side(0), out: side(1),
                departures: [{ name: 'Al Pha', teamId: 1, school: 'Duke' }] }
        ]);
        const t = (await teamPage.build(1, { season: SEASON })).turnover;
        expect(t).toMatchObject({ fromYear: SEASON - 1, season: SEASON, in: 1, out: 0, classRank: 3, classRating: 60, departures: [] });
        expect(t.arrivals).toEqual([{ name: 'Al Pha', position: 'G', stars: 4, rating: 0.95, teamId: 2, school: 'Two' }]);
    });

    test('a failed turnover read costs the panel, not the page', async () => {
        const HoopsTeamTurnover = require('../models/hoopsTeamTurnover');
        jest.spyOn(HoopsTeamTurnover, 'find').mockImplementation(() => { throw new Error('Atlas hiccup'); });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.team.school).toBe('Duke');
        expect(p.turnover).toBeNull();
    });

    test('a failed tag read costs the tags, not the page', async () => {
        const HoopsTeamStyle = require('../models/hoopsTeamStyle');
        jest.spyOn(HoopsTeamStyle, 'find').mockImplementation(() => { throw new Error('Atlas hiccup'); });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.team.school).toBe('Duke');
        expect(p.style).toBeNull();
    });

    test('a game still to play is quadranted against the latest PLAYED week, not a future one', async () => {
        await HoopsGame.create([
            game(10, 1, 1, 3),
            game(20, 9, 2, 1, { status: 'scheduled', homePoints: null, awayPoints: null })
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        const up = p.games.find(g => g.id === 20);
        expect(up).toMatchObject({ final: false, us: null, them: null, points: null, quadrant: 1 });
    });

    // Scoring pays an NCAA/NIT game on the tournament ladder and never as a
    // quadrant win (isRegular in hoops-detectors). The page must not put it
    // on the team sheet as if it were one.
    test('a postseason game has no quadrant; a conference tournament game keeps one', async () => {
        await HoopsGame.create([
            game(10, 20, 1, 2, { seasonType: 'postseason', neutralSite: true, tournament: 'NCAA', gameNotes: "Men's Basketball Championship - 1st Round" }),
            game(11, 19, 1, 4, { neutralSite: true, gameNotes: 'ACC Tournament - Final' })
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        const byId = Object.fromEntries(p.games.map(g => [g.id, g]));
        expect(byId[10]).toMatchObject({ quadrant: null, postseason: true, tournament: 'NCAA' });
        expect(byId[11]).toMatchObject({ quadrant: 1, postseason: false, tournament: null });   // #44 at a neutral site
    });

    test('a tie or a missing score is not a result', async () => {
        await HoopsGame.create([
            game(10, 1, 1, 3, { homePoints: 70, awayPoints: 70 }),
            game(11, 1, 1, 2, { homePoints: null })
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.games.every(g => !g.final)).toBe(true);
    });

    test('preseason efficiency ranks: offense higher-is-better, defense lower-is-better', async () => {
        const p = await teamPage.build(1, { season: SEASON });
        // adjOE 120 is behind UNC's 121; adjDE 90 is the best of the four.
        expect(p.preseason).toMatchObject({ rank: 1, oeRank: 2, deRank: 1, ratedTeams: 4, projectedRecord: '26-6' });
    });

    // The T-Rank chip's number: Torvik TODAY, not the October import.
    test("torvik: today's snapshot when there is one, else the preseason import, flagged", async () => {
        let p = await teamPage.build(1, { season: SEASON });
        // Preseason fallback: the same places in the field as the preseason block.
        expect(p.torvik).toEqual({ rank: 1, adjOE: 120, adjDE: 90, barthag: 0.96, oeRank: 2, deRank: 1, ratedTeams: 4, week: null, current: false });
        await HoopsTorvikRank.create(TEAMS.map((t, i) => ({
            season: SEASON, week: 6, teamId: t.id, rank: [3, 1, 300, 40][i],
            adjOE: [119, 122, 95, 118][i], adjDE: [93, 90, 110, 96][i], barthag: [0.93, 0.97, 0.1, 0.85][i]
        })));
        // Cached for RANK_TTL_MS like the ranks: a new snapshot shows once
        // the cache turns over.
        expect((await teamPage.build(1, { season: SEASON })).torvik.current).toBe(false);
        teamPage.clearRankCache();
        p = await teamPage.build(1, { season: SEASON });
        expect(p.torvik).toEqual({ rank: 3, adjOE: 119, adjDE: 93, barthag: 0.93, oeRank: 2, deRank: 2, ratedTeams: 4, week: 6, current: true });
        // The draft's preseason block is untouched.
        expect(p.preseason.rank).toBe(1);
    });

    test("a past season never reads a snapshot as today's T-Rank", async () => {
        await HoopsTorvikRank.create(TEAMS.map((t, i) => ({ season: SEASON, week: 6, teamId: t.id, rank: [3, 1, 300, 40][i] })));
        const p = await teamPage.build(1, { season: SEASON, past: true });
        expect(p.torvik).toMatchObject({ rank: 1, current: false });
    });

    test('a failed T-Rank read costs the current rank, not the page', async () => {
        jest.spyOn(HoopsTorvikRank, 'aggregate').mockImplementation(() => { throw new Error('db down'); });
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.torvik).toMatchObject({ rank: 1, current: false });
        expect(err.mock.calls.some(c => /current T-Rank not read/.test(c[0]))).toBe(true);
    });

    // One rated team with no adjDE must not count as a better defense
    // (null < 92 is true in JS): Florida's 92 is 2nd of the four that have one.
    test('a missing preseason adjDE is not counted as a better defense', async () => {
        await HoopsTeam.updateOne({ id: 3, season: SEASON }, { $set: { 'preseason.adjDE': null } });
        const p = await teamPage.build(2, { season: SEASON });
        expect(p.preseason.deRank).toBe(2);
    });

    test('a team with no preseason numbers has no preseason block', async () => {
        await HoopsTeam.create({ id: 9, season: SEASON, school: 'Nowhere', conference: 'X' });
        expect((await teamPage.build(9, { season: SEASON })).preseason).toBeNull();
    });

    test('conference standings: conference record first, overall from the same games', async () => {
        await HoopsGame.create([
            game(10, 1, 1, 4, { conferenceGame: true }),                           // Duke beats UNC (conf)
            game(11, 1, 4, 3),                                                     // UNC beats Army (non-conf)
            game(12, 2, 4, 1, { conferenceGame: true, status: 'scheduled' })      // not played
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.standings.map(r => [r.school, r.confW, r.confL, r.w, r.l])).toEqual([
            ['Duke', 1, 0, 1, 0],
            ['North Carolina', 0, 1, 1, 1]
        ]);
    });

    test('a 0-1 conference team sorts BELOW the teams yet to play one', async () => {
        await HoopsTeam.create({ id: 5, season: SEASON, school: 'Boston College', conference: 'ACC' });
        await HoopsGame.create([
            game(10, 1, 1, 5, { conferenceGame: true }),                           // Duke beats BC
            game(11, 1, 5, 3), game(12, 1, 5, 2)                                   // BC 2-0 out of conference
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.standings.map(r => r.school)).toEqual(['Duke', 'North Carolina', 'Boston College']);
    });

    // CBBD files conference tournament games as regular-season conference
    // games. Counting them would add a team's tournament run to its league
    // record every March.
    test('conference TOURNAMENT games are not conference record', async () => {
        await HoopsGame.create([
            game(10, 1, 1, 4, { conferenceGame: true }),                                                      // league game
            game(11, 18, 4, 1, { conferenceGame: true, neutralSite: true, gameNotes: 'ACC Tournament - Quarterfinal', homePoints: 90, awayPoints: 60 }),
            game(12, 19, 4, 1, { conferenceGame: true, neutralSite: true, gameNotes: "ACC Men's Basketball Championship - Final", homePoints: 90, awayPoints: 60 })
        ]);
        const p = await teamPage.build(1, { season: SEASON });
        const row = (school) => p.standings.find(r => r.school === school);
        expect(row('Duke')).toMatchObject({ confW: 1, confL: 0, w: 1, l: 2 });        // tournament losses count overall only
        expect(row('North Carolina')).toMatchObject({ confW: 0, confL: 1, w: 2, l: 1 });
        const byId = Object.fromEntries(p.games.map(g => [g.id, g]));
        expect(byId[10]).toMatchObject({ conferenceGame: true, conferenceTournament: false });
        expect(byId[12]).toMatchObject({ conferenceGame: false, conferenceTournament: true, quadrant: 1 });
    });

    test('isConfTournament: a named tournament (NCAA/NIT) is never a conference tournament', () => {
        expect(teamPage.isConfTournament({ conferenceGame: true, gameNotes: 'America East Playoffs - Final' })).toBe(true);
        expect(teamPage.isConfTournament({ conferenceGame: true, tournament: 'NIT', gameNotes: 'NIT - Championship' })).toBe(false);
        expect(teamPage.isConfTournament({ conferenceGame: false, gameNotes: 'Tournament' })).toBe(false);
        expect(teamPage.isConfTournament({ conferenceGame: true })).toBe(false);
    });

    // Scoring's rosterIds falls back to embedded teams when a season has no
    // refs; the page must name the owner whenever scoring pays one.
    test('an owner whose roster is embedded teams (no refs) is still found', async () => {
        const a = await Account.create({ firstName: 'Ann', lastName: 'A', email: 'a@example.invalid' });
        await Franchise.collection.insertOne({
            accountId: a._id, league: LEAGUE,
            seasons: [{ season: SEASON, franchiseName: 'Old Shape', teams: [{ id: 1, school: 'Duke' }], weeklyScore: [] }]
        });
        expect((await teamPage.build(1, { season: SEASON, league: LEAGUE })).owner).toMatchObject({ franchiseName: 'Old Shape' });
    });

    test('an opponent with no basketball team row is marked as having no page', async () => {
        await HoopsGame.create([game(10, 1, 1, 9999, { awayTeam: 'Division II College' })]);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.games[0].opponent).toMatchObject({ id: 9999, school: 'Division II College', hasPage: false });
    });

    test('no league: no owner, no point values — the page still renders', async () => {
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.owner).toBeNull();
        expect(p.quadrantValues).toBeNull();
    });

    test('in a league: who rosters the team, what each game banked, and this league\'s point values', async () => {
        await owner([1], [{ week: 1, score: 5, scoreByTeam: [{ teamId: 1, gameId: 10, score: 5 }, { teamId: 3, gameId: 10, score: 9 }] }]);
        // Raw insert: the ScoringConfig schema's model enum is football-only
        // ('claunts'/'graham'), so a basketball config cannot go through create().
        await ScoringConfig.collection.insertOne({ league: LEAGUE, model: 'hoops', values: { q1Win: 7 }, disabled: [], enabled: [] });
        await HoopsGame.create([game(10, 1, 2, 1, { homePoints: 62, awayPoints: 74 })]);
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE });
        // name carries the last initial: a league can have two Garretts.
        expect(p.owner).toEqual({ franchiseName: 'Hoop Dreams', firstName: 'Garrett', name: 'Garrett G.' });
        expect(p.games[0].points).toBe(5);              // its own row, not team 3's
        expect(p.quadrantValues).toMatchObject({ 1: 7, 2: 3, 3: 1, 4: 0 });
    });

    test('a team nobody rosters has no owner', async () => {
        await owner([3]);
        expect((await teamPage.build(1, { season: SEASON, league: LEAGUE })).owner).toBeNull();
    });

    test('a rescheduled game\'s stale listing drops off the schedule once the real one is final (#498)', async () => {
        await HoopsGame.create([
            game(10, 1, 1, 3),                                                        // played
            game(11, 1, 1, 3, { status: 'scheduled', homePoints: null, awayPoints: null,
                startDate: new Date(Date.UTC(2026, 10, 11)) }),                       // old listing, never tips
            game(12, 9, 1, 2, { status: 'scheduled', homePoints: null, awayPoints: null })   // a real game to come
        ]);
        const p = await teamPage.build(1, { season: SEASON, now: Date.UTC(2026, 10, 30) });
        expect(p.games.map(x => x.id)).toEqual([10, 12]);
    });

    // #502: score a week, then the ratings move (a late weekly row, a
    // re-imported preseason). The page shows what was PAID.
    test('a scored game shows the quadrant it was banked at, not today\'s', async () => {
        await HoopsGame.create([game(11, 1, 1, 3)]);                  // vs #358 Army at home: Q4 by today's ranks
        // Stored quadrant and rank deliberately disagree (#60 at home is Q2):
        // the page must read the stored quadrant, not re-derive it from the
        // stored rank, or this test could not tell the two apart.
        await owner([1], [{ week: 1, score: 5, scoreByTeam: [{ teamId: 1, gameId: 11, score: 5, quadrant: 1, oppRank: 60 }] }]);
        const g = (await teamPage.build(1, { season: SEASON, league: LEAGUE })).games.find(x => x.id === 11);
        expect(g.quadrant).toBe(1);
        expect(g.opponent.quadrantRank).toBe(60);
        expect(g.points).toBe(5);
    });

    test('a row scored before quadrants were stored is worked out as before', async () => {
        await HoopsGame.create([game(11, 1, 1, 3)]);
        await owner([1], [{ week: 1, score: 0, scoreByTeam: [{ teamId: 1, gameId: 11, score: 0 }] }]);
        const g = (await teamPage.build(1, { season: SEASON, league: LEAGUE })).games.find(x => x.id === 11);
        expect(g.quadrant).toBe(4);
        expect(g.opponent.quadrantRank).toBe(358);
    });

    test('unknown team, or no season: null', async () => {
        expect(await teamPage.build(999, { season: SEASON })).toBeNull();
        expect(await teamPage.build(1, {})).toBeNull();
    });

    test('a week\'s ranks are read once and then served from the cache', async () => {
        const HoopsRating = require('../models/hoopsRating');
        await HoopsGame.create([game(10, 1, 1, 3)]);
        await teamPage.build(1, { season: SEASON });
        const find = jest.spyOn(HoopsRating, 'find');
        await teamPage.build(1, { season: SEASON });
        expect(find).not.toHaveBeenCalled();
        teamPage.clearRankCache();
        await teamPage.build(1, { season: SEASON });
        expect(find).toHaveBeenCalled();
    });
});

// The viewer's Captain (#635): a game still to play in the week the
// viewer has captained this team shows the doubled win.
describe('the viewer\'s Captain', () => {
    const upcoming = (id, week, o = {}) => game(id, week, 1, 2, Object.assign({ status: 'scheduled', homePoints: null, awayPoints: null }, o));
    async function captainOwner({ captains = [], weeklyScore = [], enabled = true } = {}) {
        const a = await Account.create({ firstName: 'Garrett', lastName: 'G', email: 'cap@example.invalid' });
        // Army first: with nothing scored yet, the auto-captain is the first team.
        await Franchise.create({ accountId: a._id, league: LEAGUE,
            seasons: [{ season: SEASON, franchiseName: 'Hoop Dreams',
                teamRefs: [3, 1].map(id => ({ id, sport: 'basketball' })), captains, weeklyScore }] });
        await ScoringConfig.collection.insertOne({ league: LEAGUE, model: 'hoops', disabled: [], enabled: [],
            engagementBySeason: { [SEASON]: { captainEnabled: enabled, captainMultiplier: 2 } } });
        await HoopsGame.create([
            game(10, 1, 1, 3),
            upcoming(20, 2),
            upcoming(21, 2, { neutralSite: true, conferenceGame: true, gameNotes: 'ACC Tournament - First Round' }),
            upcoming(30, 3)
        ]);
        return String(a._id);
    }
    const flags = (p) => Object.fromEntries(p.games.map(g => [g.id, g.captain]));

    test('a manual pick doubles that week\'s games — never a final, a conference tournament game, or another week', async () => {
        const viewerId = await captainOwner({ captains: [{ week: 2, teamId: 1 }] });
        const findOne = jest.spyOn(ScoringConfig, 'findOne');
        // Week 1's only game (9 Nov, Eastern) is under way; the pick is for week 2.
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId, now: Date.UTC(2026, 10, 10, 2) });
        expect(p.captainMultiplier).toBe(2);
        expect(p.captainPlayingWeek).toBe(1);
        expect(flags(p)).toEqual({ 10: false, 20: true, 21: false, 30: false });
        // One config read serves the point values and the Captain.
        expect(findOne).toHaveBeenCalledTimes(1);
    });

    test('nothing left to play: no Captain reads at all', async () => {
        const viewerId = await captainOwner({ captains: [{ week: 2, teamId: 1 }] });
        await HoopsGame.updateMany({}, { $set: { status: 'final', homePoints: 80, awayPoints: 70 } });
        const aggregate = jest.spyOn(HoopsGame, 'aggregate');
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId });
        expect(p.captainMultiplier).toBeNull();
        expect(aggregate).not.toHaveBeenCalled();
    });

    test('someone else\'s page shows nothing doubled, and so does no viewer', async () => {
        await captainOwner({ captains: [{ week: 2, teamId: 1 }] });
        for (const viewerId of ['someone-else', null]) {
            const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId });
            expect(p.captainMultiplier).toBeNull();
            expect(Object.values(flags(p)).some(Boolean)).toBe(false);
        }
    });

    test('a frozen default counts as the pick; a manual pick beside it wins', async () => {
        const viewerId = await captainOwner({ captains: [
            { week: 2, teamId: 1, auto: true },
            { week: 3, teamId: 1, auto: true }, { week: 3, teamId: 3 }
        ] });
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId });
        expect(flags(p)).toMatchObject({ 20: true, 30: false });
    });

    test('nothing picked or frozen: the auto-captain from the weeks before, up to the week the picker offers', async () => {
        const viewerId = await captainOwner({ weeklyScore: [{ week: 1, score: 5,
            scoreByTeam: [{ teamId: 1, gameId: 10, score: 5 }, { teamId: 3, gameId: 10, score: 0 }] }] });
        // Week 1 locked (10 Nov), week 2 still to lock (17 Nov): the picker offers week 2.
        const now = Date.UTC(2026, 10, 16);
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId, now });
        // Week 3 has no pick yet, so nothing there reads 2× — not even the default.
        expect(flags(p)).toMatchObject({ 20: true, 30: false });
        // Army was the default only in week 1, which is played: nothing left to double.
        const army = await teamPage.build(3, { season: SEASON, league: LEAGUE, viewerId, now });
        expect(army.captainMultiplier).toBeNull();
    });

    test('every week played out: the auto-captain still resolves, as a missed freeze is scored', async () => {
        const viewerId = await captainOwner({ weeklyScore: [{ week: 1, score: 5,
            scoreByTeam: [{ teamId: 1, gameId: 10, score: 5 }] }] });
        // Past every lock there is no week on offer; games 20 and 30 are late, not stale.
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId, now: Date.UTC(2026, 10, 24, 6) });
        expect(flags(p)).toMatchObject({ 20: true, 30: true });
    });

    test('a failed Captain read costs the 2×, not the page', async () => {
        const viewerId = await captainOwner({ captains: [{ week: 2, teamId: 1 }] });
        jest.spyOn(HoopsGame, 'aggregate').mockRejectedValue(new Error('M0 hiccup'));
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId });
        expect(p.captainMultiplier).toBeNull();
        expect(p.games).toHaveLength(4);
        expect(err).toHaveBeenCalledWith(expect.stringContaining('Captain not read'));
    });

    test('a league not playing Captain doubles nothing', async () => {
        const viewerId = await captainOwner({ captains: [{ week: 2, teamId: 1 }], enabled: false });
        const p = await teamPage.build(1, { season: SEASON, league: LEAGUE, viewerId });
        expect(p.captainMultiplier).toBeNull();
        expect(flags(p)[20]).toBe(false);
    });

    test('the route reads the viewer from the Auth0 profile', async () => {
        const viewerId = await captainOwner({ captains: [{ week: 2, teamId: 1 }] });
        jest.spyOn(leagueSelection, 'viewableBy').mockResolvedValue([LEAGUE]);
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue(LEAGUE);
        const app = express();
        app.use((req, _res, next) => { req.effUser = { user_metadata: { metadata: { userId: viewerId } } }; next(); });
        app.use('/hoops/teams', require('../routes/hoopsTeams'));
        const res = await request(app).get('/hoops/teams/1/page');
        expect(res.status).toBe(200);
        expect(res.body.captainMultiplier).toBe(2);
        expect(res.body.games.find(g => g.id === 20).captain).toBe(true);
        // The owner's roster entry stays on the server.
        expect(JSON.stringify(res.body)).not.toContain('captains');
    });
});

describe('GET /hoops/teams/:id/page', () => {
    const app = express();
    app.use('/hoops/teams', require('../routes/hoopsTeams'));
    // Most of these are about the page; the viewer is in the basketball
    // league unless a test says otherwise.
    beforeEach(() => { jest.spyOn(leagueSelection, 'viewableBy').mockResolvedValue([LEAGUE, 'graham-league']); });

    // The league is unannounced, and EXISTENCE counts: someone in no
    // basketball league must not learn there is any basketball at all.
    test('a viewer in no basketball league gets a plain 404', async () => {
        leagueSelection.viewableBy.mockResolvedValue(['graham-league']);
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue('graham-league');
        const res = await request(app).get('/hoops/teams/1/page');
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: 'Not found' });
    });

    test('a failed visibility check refuses rather than reveals', async () => {
        leagueSelection.viewableBy.mockRejectedValue(new Error('M0 hiccup'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        expect((await request(app).get('/hoops/teams/1/page')).status).toBe(404);
    });

    test('uses the SERVER\'s league selection for ownership — a ?league= is ignored', async () => {
        await owner([1]);
        await HoopsGame.create([game(10, 1, 1, 3)]);
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue(LEAGUE);
        const res = await request(app).get('/hoops/teams/1/page?league=someone-elses');
        expect(res.status).toBe(200);
        expect(res.body.owner).toMatchObject({ franchiseName: 'Hoop Dreams' });
        expect(res.body.team.school).toBe('Duke');
    });

    test('a basketball member VIEWING a football league gets the page without anyone\'s roster', async () => {
        await owner([1]);
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue('graham-league');
        const res = await request(app).get('/hoops/teams/1/page');
        expect(res.status).toBe(200);
        expect(res.body.owner).toBeNull();
        expect(res.body.season).toBe(SEASON);
    });

    test('a failed league lookup still serves the page', async () => {
        jest.spyOn(leagueSelection, 'selectedLeague').mockRejectedValue(new Error('M0 hiccup'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await request(app).get('/hoops/teams/1/page');
        expect(res.status).toBe(200);
        expect(res.body.owner).toBeNull();
    });

    test('400 for a non-numeric id, 404 for an unknown team', async () => {
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue('');
        expect((await request(app).get('/hoops/teams/duke/page')).status).toBe(400);
        expect((await request(app).get('/hoops/teams/999/page')).status).toBe(404);
    });

    test('404 when no basketball season is active', async () => {
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue('');
        jest.spyOn(seasons, 'activeSeason').mockReturnValue(null);
        expect((await request(app).get('/hoops/teams/1/page')).status).toBe(404);
    });

    // Past seasons (#659's backfill): the schedule and results of a season no
    // league played, with nothing graded on ranks that were never kept.
    describe('?season= a past season', () => {
        const PAST = SEASON - 1;
        beforeEach(async () => {
            await HoopsTeam.create(TEAMS.map(t => Object.assign({ season: PAST }, t, { preseason: undefined })));
            await HoopsGame.create([
                game(10, 1, 1, 3),
                game(50, 1, 2, 1, { season: PAST, homePoints: 60, awayPoints: 75 }),   // a road win at Florida
                game(51, 2, 1, 4, { season: PAST, conferenceGame: true }),
                game(52, 20, 1, 2, { season: PAST, seasonType: 'postseason', tournament: 'NCAA', homeSeed: 1, awaySeed: 8 })
            ]);
            jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue(LEAGUE);
        });

        test('serves that season: its games and record, no quadrant, owner or Captain', async () => {
            // An owner WITH a roster entry for the past season, so only the
            // past-season rule can keep it off the page.
            await owner([1]);
            await Franchise.updateOne({ league: LEAGUE }, { $push: { seasons: { season: PAST, franchiseName: 'Old Dreams',
                teamRefs: [{ id: 1, sport: 'basketball' }], weeklyScore: [] } } });
            const res = await request(app).get(`/hoops/teams/1/page?season=${PAST}`);
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ season: PAST, past: true, owner: null, captainMultiplier: null, style: null, turnover: null });
            expect(res.body.games.map(g => [g.id, g.quadrant])).toEqual([[50, null], [51, null], [52, null]]);
            expect(res.body.games[2]).toMatchObject({ postseason: true, tournament: 'NCAA' });
        });

        test('lists every season the team has a regular-season schedule for, current first', async () => {
            await HoopsGame.create(game(60, 1, 4, 1, { season: PAST - 2 }));                       // UNC v Duke, two years back
            await HoopsGame.create(game(61, 20, 1, 2, { season: PAST - 1, seasonType: 'postseason' })); // a tournament alone is no schedule
            const res = await request(app).get('/hoops/teams/1/page');
            expect(res.body).toMatchObject({ season: SEASON, past: false, currentSeason: SEASON, seasons: [SEASON, PAST, PAST - 2] });
            const army = await request(app).get('/hoops/teams/3/page');
            expect(army.body.seasons).toEqual([SEASON]);
        });

        test('naming the current season is the ordinary page', async () => {
            await owner([1]);
            const res = await request(app).get(`/hoops/teams/1/page?season=${SEASON}`);
            expect(res.body).toMatchObject({ season: SEASON, past: false, owner: { franchiseName: 'Hoop Dreams' } });
        });

        test('404 for a later season, a non-number, or a past season with no team row', async () => {
            expect((await request(app).get(`/hoops/teams/1/page?season=${SEASON + 1}`)).status).toBe(404);
            expect((await request(app).get('/hoops/teams/1/page?season=last')).status).toBe(404);
            expect((await request(app).get(`/hoops/teams/1/page?season=${PAST - 5}`)).status).toBe(404);
        });

        test('an empty ?season= is the current season', async () => {
            expect((await request(app).get('/hoops/teams/1/page?season=')).body.season).toBe(SEASON);
        });
    });

    test('500 with a plain message when the build throws', async () => {
        jest.spyOn(leagueSelection, 'selectedLeague').mockResolvedValue('');
        jest.spyOn(teamPage, 'build').mockRejectedValue(new Error('boom'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await request(app).get('/hoops/teams/1/page');
        expect(res.status).toBe(500);
        expect(res.body.message).toBe('Could not load this team');
    });
});

// ---- stats import ---------------------------------------------------------

const teamRow = (teamId, o = {}) => Object.assign({
    teamId, games: 10, wins: 8, losses: 2, pace: 68.2,
    teamStats: { possessions: 680, rating: 118.4, trueShooting: 58.1, assists: 150, steals: 70, blocks: 40,
        fieldGoals: { pct: 48.2, attempted: 600 }, threePointFieldGoals: { pct: 36.0, attempted: 240 },
        freeThrows: { pct: 74.0 }, rebounds: { total: 380 }, points: { total: 800, inPaint: 320, fastBreak: 90 },
        fourFactors: { effectiveFieldGoalPct: 55.1, turnoverRatio: 0.15, offensiveReboundPct: 31.2, freeThrowRate: 34.0 } },
    opponentStats: { rating: 96.0, fieldGoals: { attempted: 0 }, fourFactors: { effectiveFieldGoalPct: 46.0 } }
}, o);
const playerRow = (teamId, name, points, o = {}) => Object.assign({
    teamId, athleteId: points, name, position: 'G', games: 10, starts: 10, minutes: 300, points,
    rebounds: { total: 40 }, assists: 30, steals: 10, blocks: 2,
    threePointFieldGoals: { made: 20, pct: 40.0 }, trueShootingPct: 0.596, usage: 22, netRating: 15,
    winShares: { total: 1.5 }
}, o);

describe('hoops-stats', () => {
    test('keeps only D-I teams, slims the payload, and sorts players by points', () => {
        const ops = hoopsStats.buildOps(SEASON,
            [teamRow(1), teamRow(9999)],                                   // 9999 is not D-I
            [playerRow(1, 'Role Player', 60), playerRow(1, 'Star', 200), playerRow(9999, 'D-II', 300), playerRow(1, '', 10)],
            [1, 2], new Date('2027-01-01'));
        expect(ops).toHaveLength(1);
        const doc = ops[0].updateOne.update.$set;
        expect(ops[0].updateOne.filter).toEqual({ season: SEASON, teamId: 1 });
        expect(doc.players.map(p => p.name)).toEqual(['Star', 'Role Player']);   // nameless row dropped
        expect(doc.team).toMatchObject({ efgPct: 55.1, tovRatio: 0.15, threeRate: 40, rating: 118.4, paintPoints: 320 });
        expect(doc.opponent.threeRate).toBeUndefined();                         // 0 attempts: no rate, not NaN
        expect(doc.players[0]).toMatchObject({ trueShootingPct: 59.6, rebounds: 40, threeMade: 20, winShares: 1.5 });
    });

    // Converted by which field it is, not by size: a player's fraction can
    // pass 1 on a tiny sample, and a "<= 1 is a fraction" guess stored 1.5
    // as 1.5% instead of 150%.
    test('player true shooting is a fraction, ALWAYS converted — even above 1', () => {
        expect(hoopsStats.fractionToPercent(0.546)).toBe(54.6);
        expect(hoopsStats.fractionToPercent(1.5)).toBe(150);
        expect(hoopsStats.fractionToPercent(null)).toBeUndefined();
        expect(hoopsStats.fractionToPercent('n/a')).toBeUndefined();
        expect(hoopsStats.slimPlayer({ name: 'X', trueShootingPct: 1.5 }).trueShootingPct).toBe(150);
    });

    test('a player keeps CBBD\'s athleteSourceId as sourceId — the ESPN id, a string', () => {
        expect(hoopsStats.slimPlayer({ name: 'X', athleteId: 208, athleteSourceId: 4711256 })).toMatchObject({ athleteId: 208, sourceId: '4711256' });
        expect(hoopsStats.slimPlayer({ name: 'X', athleteId: 208 }).sourceId).toBeUndefined();
        expect(hoopsStats.slimPlayer({ name: 'X', athleteSourceId: '  ' }).sourceId).toBeUndefined();
    });

    test('team true shooting is already a percent and is left alone', () => {
        expect(hoopsStats.slimTeam({ teamStats: { trueShooting: 0.9 } }).team.trueShooting).toBe(0.9);
    });

    test('a team with players but no team row still gets a document', () => {
        const ops = hoopsStats.buildOps(SEASON, [], [playerRow(2, 'Solo', 50)], [2]);
        expect(ops[0].updateOne.update.$set).toMatchObject({ teamId: 2, players: [expect.objectContaining({ name: 'Solo' })] });
    });

    test('importSeason: two CBBD calls, upserts by (season, team), and a re-run replaces', async () => {
        const get = jest.spyOn(cbbd, 'cbbdGet').mockImplementation(async (path) => (
            path === '/stats/team/season'
                ? { data: [teamRow(1)], remainingCalls: 100 }
                : { data: [playerRow(1, 'Star', 200)], remainingCalls: 99 }));
        const out = await hoopsStats.importSeason(SEASON);
        expect(out).toMatchObject({ season: SEASON, teams: 1, players: 1, remainingCalls: 99 });
        expect(get.mock.calls.map(c => c[0]).sort()).toEqual(['/stats/player/season', '/stats/team/season']);
        expect(get.mock.calls[0][1]).toEqual({ season: SEASON });

        get.mockImplementation(async (path) => (
            path === '/stats/team/season'
                ? { data: [teamRow(1, { wins: 9 })], remainingCalls: null }
                : { data: [], remainingCalls: null }));
        await hoopsStats.importSeason(SEASON);
        const rows = await HoopsTeamStats.find({ season: SEASON }).lean();
        expect(rows).toHaveLength(1);
        expect(rows[0].wins).toBe(9);
    });

    test('importSeason spends no calls when no teams are ingested, and refuses a non-year', async () => {
        const get = jest.spyOn(cbbd, 'cbbdGet');
        expect(await hoopsStats.importSeason(2031)).toMatchObject({ skippedReason: 'no hoops teams ingested' });
        expect(get).not.toHaveBeenCalled();
        await expect(hoopsStats.importSeason('soon')).rejects.toThrow('must be a year');
    });

    test('the page carries the imported stats', async () => {
        jest.spyOn(cbbd, 'cbbdGet').mockImplementation(async (path) => (
            path === '/stats/team/season' ? { data: [teamRow(1)] } : { data: [playerRow(1, 'Star', 200)] }));
        await hoopsStats.importSeason(SEASON);
        const p = await teamPage.build(1, { season: SEASON });
        expect(p.stats).toMatchObject({ games: 10, pace: 68.2, players: [expect.objectContaining({ name: 'Star' })] });
    });
});

describe('hoops-stats job', () => {
    const NOW = new Date(Date.UTC(2026, 10, 12));
    const boxScore = require('../modules/hoops-box-score');

    beforeEach(() => {
        // The box batch has its own tests (HoopsGamePage.spec.js); here it
        // must simply never reach CBBD.
        jest.spyOn(boxScore, 'ingestRecent').mockResolvedValue({ season: SEASON, games: 3, stored: 3 });
        jest.spyOn(require('../modules/hoops-shots'), 'ingestShots').mockResolvedValue({ season: SEASON, games: 0, stored: 0, skippedReason: 'all charted' });
        jest.spyOn(jobLogger, 'startRun').mockResolvedValue('run-1');
        jest.spyOn(jobLogger, 'finishRun').mockResolvedValue();
        jest.spyOn(jobMailer, 'sendJobEmail').mockResolvedValue();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    test('skips, free and silent, when nothing has gone final in three days', async () => {
        const imp = jest.spyOn(hoopsStats, 'importSeason');
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 9, 1)) }));
        expect(await statsJob.run({ now: NOW })).toEqual({ skippedReason: 'no recent results' });
        expect(imp).not.toHaveBeenCalled();
        expect(jobLogger.startRun).not.toHaveBeenCalled();
    });

    test('skips with no basketball league at all', async () => {
        await League.deleteMany({});
        await seasons.prime();
        expect(await statsJob.run({ now: NOW })).toEqual({ skippedReason: 'no basketball leagues' });
    });

    test('imports after recent results, and records the run', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, teams: 365, players: 5000 });
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        const out = await statsJob.run({ now: NOW });
        expect(out.summary).toBe(`${SEASON}: 365 team(s), 5000 player(s) | ${SEASON} boxes: 3/3 stored | ${SEASON} shots: all charted`);
        expect(jobLogger.finishRun).toHaveBeenCalledWith('run-1', 'success', out.summary);
        expect(jobMailer.sendJobEmail).not.toHaveBeenCalled();
    });

    test('a failed import is recorded as an error, not swallowed', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockRejectedValue(new Error('CBBD 503'));
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        const out = await statsJob.run({ now: NOW });
        expect(out.failed).toBe('CBBD 503');
        expect(jobLogger.finishRun).toHaveBeenCalledWith('run-1', 'error', `${SEASON}: FAILED CBBD 503 | ${SEASON} boxes: 3/3 stored | ${SEASON} shots: all charted`);
        // And mailed (#566).
        expect(jobMailer.sendJobEmail).toHaveBeenCalledTimes(1);
        expect(jobMailer.sendJobEmail.mock.calls[0][0]).toMatchObject({ label: 'Hoops Stats', ok: false, error: out.summary });
    });

    // #574: a throw BEFORE the per-season loop used to reach only the
    // scheduler's console line — no mail, no JobRun.
    test('a failure in the league lookup mails once, and still throws', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(League, 'find').mockImplementation(() => { throw new Error('mongo down'); });
        await expect(statsJob.run({ now: NOW })).rejects.toThrow('mongo down');
        expect(jobMailer.sendJobEmail).toHaveBeenCalledTimes(1);
        expect(jobMailer.sendJobEmail.mock.calls[0][0]).toMatchObject({ label: 'Hoops Stats', ok: false });
        expect(jobMailer.sendJobEmail.mock.calls[0][0].error).toMatch(/mongo down/);
        // And a red row, or /hoops/admin keeps showing the last green run.
        expect(jobLogger.startRun).toHaveBeenCalledWith('hoops-stats');
        expect(jobLogger.finishRun).toHaveBeenCalledTimes(1);
        expect(jobLogger.finishRun).toHaveBeenCalledWith('run-1', 'error', 'mongo down');
    });

    test('so does the recent-results check, which sits outside the per-season try', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(HoopsGame, 'exists').mockRejectedValue(new Error('exists timed out'));
        await expect(statsJob.run({ now: NOW })).rejects.toThrow('exists timed out');
        expect(jobMailer.sendJobEmail).toHaveBeenCalledTimes(1);
        expect(jobMailer.sendJobEmail.mock.calls[0][0].error).toMatch(/exists timed out/);
    });

    test('a skipped import (no teams) is reported in the summary', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, skippedReason: 'no hoops teams ingested' });
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        expect((await statsJob.run({ now: NOW })).summary).toBe(`${SEASON}: no hoops teams ingested | ${SEASON} boxes: 3/3 stored | ${SEASON} shots: all charted`);
    });

    test('a box window at the row cap is recorded as an ERROR, not a quiet success', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, teams: 1, players: 1 });
        boxScore.ingestRecent.mockResolvedValue({ season: SEASON, games: 9, stored: 4, capped: true });
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        const out = await statsJob.run({ now: NOW });
        expect(jobLogger.finishRun).toHaveBeenCalledWith('run-1', 'error', out.summary);
    });

    test('the box batch runs on its own: a box failure is recorded, and the stats still import', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, teams: 365, players: 5000 });
        boxScore.ingestRecent.mockRejectedValue(new Error('CBBD 429'));
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        const out = await statsJob.run({ now: NOW });
        expect(out.summary).toBe(`${SEASON}: 365 team(s), 5000 player(s) | ${SEASON} boxes: FAILED CBBD 429 | ${SEASON} shots: all charted`);
        expect(jobLogger.finishRun).toHaveBeenCalledWith('run-1', 'error', out.summary);
    });

    test('a capped box window says so in the summary', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, teams: 1, players: 1 });
        boxScore.ingestRecent.mockResolvedValue({ season: SEASON, games: 9, stored: 4, capped: true });
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        expect((await statsJob.run({ now: NOW })).summary).toContain('boxes: 4/9 stored (HIT THE 3000-ROW CAP');
    });

    test('nothing final in the window: the box batch says so', async () => {
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ season: SEASON, teams: 1, players: 1 });
        boxScore.ingestRecent.mockResolvedValue({ season: SEASON, games: 0, stored: 0, skippedReason: 'nothing final' });
        await HoopsGame.create(game(10, 1, 1, 3, { startDate: new Date(Date.UTC(2026, 10, 11)) }));
        expect((await statsJob.run({ now: NOW })).summary).toContain('boxes: nothing final');
    });

    test('shot charts are in the summary: counts, what is not posted yet, deferred and failed', async () => {
        await HoopsGame.create({ id: 1, season: SEASON, seasonType: 'regular', status: 'final', startDate: new Date(NOW.getTime() - 3600e3), homeTeamId: 1, homeTeam: 'A', awayTeamId: 2, awayTeam: 'B' });
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ teams: 365, players: 5000 });
        require('../modules/hoops-shots').ingestShots.mockResolvedValue({ games: 9, stored: 5, empty: 2, deferred: 1, failed: 1 });
        const out = await statsJob.run({ now: NOW });
        expect(out.summary).toContain(`${SEASON} shots: 5/9 charted, 2 not posted yet, 1 deferred, 1 failed`);
        expect(out.failed).toBeNull();
    });

    test('a shot-chart fetch that breaks is a failure of the run', async () => {
        await HoopsGame.create({ id: 1, season: SEASON, seasonType: 'regular', status: 'final', startDate: new Date(NOW.getTime() - 3600e3), homeTeamId: 1, homeTeam: 'A', awayTeamId: 2, awayTeam: 'B' });
        jest.spyOn(hoopsStats, 'importSeason').mockResolvedValue({ teams: 365, players: 5000 });
        require('../modules/hoops-shots').ingestShots.mockRejectedValue(new Error('Could not reach CBBD'));
        const out = await statsJob.run({ now: NOW });
        expect(out.failed).toBe('Could not reach CBBD');
        expect(out.summary).toContain(`${SEASON} shots: FAILED Could not reach CBBD`);
        expect(jobMailer.sendJobEmail).toHaveBeenCalledTimes(1);
    });
});
