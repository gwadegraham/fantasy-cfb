// GET /standings/full-season-recap — the whole-season Season Recap.
//
// Pins the gate (nothing until the stored CFP bracket names a champion,
// nothing on a basketball league) and that a ready recap ends on the champion.

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const User = require('../models/user');
const Franchise = require('../models/franchise');
const CfpBracket = require('../models/cfpBracket');
const League = require('../models/league');
const Team = require('../models/team');
const Draft = require('../models/draft');
const Game = require('../models/game');

const LEAGUE = 'graham-league';
const SEASON = 2025;
const app = express();
app.use('/standings', require('../routes/standings'));

useMongo();

function fullTeam(id, school) {
    return {
        id, school, mascot: 'M', abbreviation: school.slice(0, 3).toUpperCase(),
        conference: 'Big Ten', color: '#000', logos: [`${school}.png`],
        location: { venue_id: id, name: 'V', city: 'C', state: 'ST', zip: '1', latitude: 1, longitude: 1, capacity: 100, grass: true, dome: false },
        seasons: [{ season: SEASON, conference: 'Big Ten' }]
    };
}
const week = (w, teamId, school, score) => ({ week: w, score, scoreByTeam: [{ team: school, teamId, score }] });

let annId;
beforeEach(async () => {
    await User.create([
        { firstName: 'Ann', lastName: 'A', league: LEAGUE, seasons: [{ season: SEASON, cumulativeScore: 50, teams: [fullTeam(1, 'Oregon')], weeklyScore: [week(1, 1, 'Oregon', 20), week(2, 1, 'Oregon', 30)] }] },
        { firstName: 'Bob', lastName: 'B', league: LEAGUE, seasons: [{ season: SEASON, cumulativeScore: 30, teams: [fullTeam(2, 'Iowa')], weeklyScore: [week(1, 2, 'Iowa', 25), week(2, 2, 'Iowa', 5)] }] }
    ]);
    await mirrorUsers();
    const ann = await Franchise.findOne({ league: LEAGUE, 'seasons.teams.id': 1 }).lean();
    annId = String(ann.accountId);   // routes speak account ids (franchise-repo)
});

const get = (league, id) => request(app).get(`/standings/full-season-recap/${league || LEAGUE}/${SEASON}/${id || annId}`);
const BRACKET = { season: SEASON, teamCount: 12, participants: [{ teamId: 1, school: 'Oregon', seed: 5 }], games: [{ gameId: 9, round: 'championship' }] };

test('not ready before the bracket is stored', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ready: false, slides: [] });
});

test('not ready while the bracket has no champion (Selection Sunday to the title game)', async () => {
    await CfpBracket.create(BRACKET);
    const res = await get();
    expect(res.body).toMatchObject({ ready: false, slides: [] });
});

test('ready once there is a champion; ends on the champion with its logo', async () => {
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' } });
    await Team.create({ ...fullTeam(7, 'Indiana') });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ league: LEAGUE, ready: true, total: 50, rank: 1 });
    const slides = res.body.slides;
    expect(slides[0].kicker).toBe('Season Recap');
    expect(slides[slides.length - 1]).toMatchObject({ id: 'champion', title: 'Indiana', logo: 'Indiana.png', cta: { href: '/hall-of-fame' } });
});

test('ready also carries the full-screen story: ladder and champion colours', async () => {
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' } });
    // A dark-mode logo first: the cream ring must get the light-background one.
    await Team.create({ ...fullTeam(7, 'Indiana'), color: '#990000', logos: ['logos-dark/500/84.png', 'logos/500/84.png'] });
    const { story } = (await get()).body;
    expect(story.champion.ringLogo).toBe('logos/500/84.png');
    expect(story).toMatchObject({ season: SEASON, managers: 2, total: 50 });
    expect(story.standing.ladder.map(r => [r.total, r.me])).toEqual([[50, true], [30, false]]);
    expect(story.champion).toMatchObject({ school: 'Indiana', color: '#990000', ink: '#f1e8d4', owner: null });
    expect(story.draft).toBeNull();   // no stored draft
});

test("the story reads the league's stored draft", async () => {
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' } });
    await Draft.create({ league: LEAGUE, season: SEASON, totalRounds: 3, picks: [
        { round: 1, overall: 1, userId: annId, team: { id: 50, school: 'Kent State' } },
        { round: 2, overall: 3, userId: annId, team: { id: 51, school: 'Akron' } },
        { round: 3, overall: 5, userId: annId, team: { id: 1, school: 'Oregon' } }
    ] });
    const { story } = (await get()).body;
    expect(story.draft.steal).toMatchObject({ school: 'Oregon', round: 3, beat: 2, score: 50 });
});

test("the Postseason MVP's bowl comes from the bracket's game names", async () => {
    const ann = await User.findOne({ firstName: 'Ann' });
    ann.seasons[0].weeklyScore.push({ week: 1, season: 'postseason', score: 12, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 9, score: 12 }] });
    await ann.save();
    await mirrorUsers();
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' },
        games: [{ gameId: 9, round: 'championship', bowlName: 'Allstate Sugar Bowl' }] });
    const { story } = (await get()).body;
    expect(story.postMvp).toMatchObject({ school: 'Oregon', games: ['Sugar Bowl'] });
});

test("a non-playoff bowl's name comes from the schedule", async () => {
    const ann = await User.findOne({ firstName: 'Ann' });
    ann.seasons[0].weeklyScore.push({ week: 1, season: 'postseason', score: 12, scoreByTeam: [{ team: 'Oregon', teamId: 1, gameId: 77, score: 12 }] });
    await ann.save();
    await mirrorUsers();
    await Game.collection.insertOne({ id: 77, season: SEASON, seasonType: 'postseason', notes: 'Cheez-It Citrus Bowl' });
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' } });
    const { story } = (await get()).body;
    expect(story.postMvp.games).toEqual(['Citrus Bowl']);
});

test('a champion with no Team doc still makes a story, logo-less', async () => {
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 7, school: 'Indiana' } });
    const res = await get();
    const last = res.body.slides[res.body.slides.length - 1];
    expect(last).toMatchObject({ id: 'champion', title: 'Indiana' });
    expect(last.logo).toBeNull();
});

test('a manager not in the league gets nothing', async () => {
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 1, school: 'Oregon' } });
    const res = await get(LEAGUE, '000000000000000000000000');
    expect(res.body.ready).toBe(false);
});

test('a basketball league never gets one', async () => {
    await League.create({ code: 'hoops-league', name: 'Hoops', sport: 'basketball' });
    await CfpBracket.create({ ...BRACKET, champion: { teamId: 1, school: 'Oregon' } });
    const res = await get('hoops-league');
    expect(res.body.ready).toBe(false);
});

test('a bad season is not ready, not an error', async () => {
    const res = await request(app).get(`/standings/full-season-recap/${LEAGUE}/abc/${annId}`);
    expect(res.status).toBe(200);
    expect(res.body.ready).toBe(false);
});
