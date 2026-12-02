// GET /standings/season-recap — the Regular Season Recap.
//
// Pins the gate (nothing until the CFP bracket is stored, nothing on a
// basketball league) and that a ready recap ends on the bracket page.

const express = require('express');
const request = require('supertest');
const { useMongo, mirrorUsers } = require('./helpers/mongo');
const User = require('../models/user');
const Franchise = require('../models/franchise');
const CfpBracket = require('../models/cfpBracket');
const League = require('../models/league');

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

const get = (league, id) => request(app).get(`/standings/season-recap/${league || LEAGUE}/${SEASON}/${id || annId}`);

test('not ready before the bracket is stored', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ready: false, slides: [] });
});

test('ready once the bracket is stored, and the story ends on the CFP bracket', async () => {
    await CfpBracket.create({ season: SEASON, teamCount: 12, participants: [{ teamId: 1, school: 'Oregon', seed: 5 }] });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.ready).toBe(true);
    expect(res.body.total).toBe(50);
    expect(res.body.rank).toBe(1);
    const slides = res.body.slides;
    expect(slides[0].kicker).toBe('Regular Season Recap');
    expect(slides[slides.length - 1]).toMatchObject({ id: 'cfp', title: '1 team in the field', cta: { href: '/cfp-bracket' } });
});

test('a manager not in the league gets nothing', async () => {
    await CfpBracket.create({ season: SEASON, teamCount: 12, participants: [{ teamId: 1, school: 'Oregon', seed: 5 }] });
    const res = await get(LEAGUE, '000000000000000000000000');
    expect(res.body.ready).toBe(false);
});

test('a basketball league never gets one', async () => {
    await League.create({ code: 'hoops-league', name: 'Hoops', sport: 'basketball' });
    await CfpBracket.create({ season: SEASON, teamCount: 12, participants: [{ teamId: 1, school: 'Oregon', seed: 5 }] });
    const res = await get('hoops-league');
    expect(res.body.ready).toBe(false);
});
