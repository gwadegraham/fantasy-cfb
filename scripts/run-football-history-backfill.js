#!/usr/bin/env node
//
// Store past football seasons (2014 on): teams' conferences, the full FBS
// schedule and results, polls, records, betting lines, ESPN's weekly FPI,
// season team stats and leaders, and recruiting-class ranks.
// See modules/football-history-backfill.js for what each part writes.
//
//   npm run football:history                    <- every season 2014 to last season
//   npm run football:history -- 2016 2017       <- named seasons
//   npm run football:history -- --dry-run       <- fetch and check, write nothing
//   npm run football:history -- --force         <- refetch parts already stored
//   heroku run -a fantasy-cfb npm run football:history    <- the prod fill
//
// About 9 billable CFBD calls a season, and none for a part already stored in
// full (so a re-run is free). ESPN's FPI is free.

if (process.env.NODE_ENV !== 'production') {
    require('dotenv').config();
}

const mongoose = require('mongoose');
const seasons = require('../modules/active-season');
const history = require('../modules/football-history-backfill');

function line(r) {
    if (r.status === 'stored') return `already stored (${r.stored}), no call made`;
    const extra = [];
    if (r.labelled) extra.push(`${r.labelled} title games labelled`);
    if (r.honest != null) extra.push(`${r.honest} rows from before kickoff`);
    if (r.missing && r.missing.length) extra.push(`no team doc for: ${r.missing.join(', ')}`);
    return `${r.status}, ${r.fetched} fetched, ${r.written} written`
        + (r.remainingCalls != null ? ` (CFBD calls left: ${r.remainingCalls})` : '')
        + (extra.length ? ` — ${extra.join('; ')}` : '');
}

async function main() {
    const args = process.argv.slice(2);
    const opts = { dryRun: args.includes('--dry-run'), force: args.includes('--force') };
    const named = args.filter(a => !a.startsWith('--')).map(Number);

    await mongoose.connect(process.env.DATABASE_URL);
    await seasons.prime();
    const list = named.length ? named : history.pastSeasons();
    // One season at a time: a season that fails is reported and the rest still
    // run (stored parts are skipped on a re-run, so retrying it costs nothing).
    const failed = [];
    for (const season of list.sort((a, b) => a - b)) {
        try {
            const [result] = await history.backfill([season], opts);
            result.parts.forEach(p => console.log(`${season} ${p.part}: ${line(p)}`));
        } catch (err) {
            failed.push(season);
            console.error(`${season} FAILED: ${err.message || err}`);
        }
    }
    if (failed.length) console.error(`Failed: ${failed.join(', ')} — fix and re-run those seasons.`);
    return failed.length ? 1 : 0;
}

main()
    .then(code => mongoose.disconnect().then(() => process.exit(code)))
    .catch(err => {
        console.error(err.message || err);
        mongoose.disconnect().finally(() => process.exit(1));
    });
