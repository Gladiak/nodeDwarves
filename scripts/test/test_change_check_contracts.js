#!/usr/bin/env node
'use strict';

// Change check contracts (experiments/change_check.js): the rule on made-up games (go, stop, not proved, the leaders
// apart, the declared counters), the check file's validation, and the whole command on a tiny rule: the reference
// recorded and reused, a change that does nothing stopped, a game changed with the switch off refused.

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RULE, counterOf, idleReason, judge, judgeExpectation, judgeWindow, logPeople, parseArgs, readCheck, runCheck, sameWhereKnown } = require('../../experiments/change_check');

// A made-up game row: people by season (the same every season), extinct after `lived` seasons when given.
function row(pop, { births = 10, lived = null } = {}) {
  return { summary: { births, avoidable_deaths: 0 }, seasons: Array.from({ length: lived === null ? 60 : lived }, () => ({ pop })),
    judged: { stability: { extinct: lived !== null }, population: { peak: pop, final: lived === null ? pop : 0 } } };
}

// Pairs of 24 worlds for both leaders; `effect(leader, world)` multiplies the variant's people.
function pairs(effect, births = () => 10) {
  return ['champion', 'council'].flatMap((leader) => Array.from({ length: 24 }, (_, world) => ({ leader, world,
    reference: row(200 + world), variant: row((200 + world) * effect(leader, world), { births: births(world) }) })));
}

// The rule of one window, and people read over a span of years.
function windowContracts() {
  const around = (m, spread) => Array.from({ length: 24 }, (_, i) => m + (i % 2 ? spread : -spread));
  assert.equal(judgeWindow(around(0, 0.05)).verdict, 'go');
  assert.equal(judgeWindow(around(Math.log(0.9), 0.05)).verdict, 'stop');
  assert.equal(judgeWindow(around(Math.log(0.95), 0.05)).verdict, 'unproved');
  assert.equal(judgeWindow(around(Math.log(0.88), 3)).verdict, 'stop', 'a mean loss past stopAt stops whatever the noise');
  assert.equal(judgeWindow([0.1]).verdict, 'unproved');
  assert.equal(judgeWindow([]).verdict, 'unproved');
  assert.equal(logPeople(row(100), 5, 10), Math.log(100));
  assert.equal(logPeople(row(100, { lived: 30 }), 5, 10), Math.log(50), 'the years after an extinction are empty');
  assert.equal(logPeople(row(100, { lived: 10 }), 5, 10), 0);
  const ended = row(100);
  ended.seasons.length = 30;
  assert.equal(logPeople(ended, 10, 15), null, 'an Age ended before the span says nothing about it');
}

// The whole verdict: both leaders, one of them, the counters.
function verdictContracts() {
  const noise = (world) => (world % 2 ? 1.02 : 0.98);
  assert.equal(judge(pairs((_, w) => noise(w)), []).verdict, 'GO ON');
  assert.equal(judge(pairs((_, w) => 0.8 * noise(w)), []).verdict, 'STOP');
  for (const leader of ['champion', 'council']) {
    const outcome = judge(pairs((l, w) => (l === leader ? 0.8 : 1) * noise(w)), []);
    assert.equal(outcome.verdict, 'LEADERS DISAGREE');
    assert.match(outcome.advice, new RegExp(`Only the ${leader}`));
  }
  const late = pairs((l, w) => noise(w)).map((pair) => {
    if (pair.leader === 'council') pair.variant.seasons = pair.variant.seasons.map((s, i) => ({ pop: i < 40 ? s.pop : s.pop / 4 }));
    return pair;
  });
  assert.equal(judge(late, []).verdict, 'GO ON', 'the council\'s years 10-15 are reported, never judged');
  const births = { counter: 'summary.births', direction: 'up' };
  const more = pairs((_, w) => noise(w), (w) => 12 + (w % 3));
  assert.equal(judge(more, [births]).verdict, 'GO ON');
  assert.equal(judge(more, [{ ...births, direction: 'down' }]).verdict, 'NOT PROVED');
  assert.equal(judgeExpectation({ ...births, direction: 'down' }, more).verdict, 'opposite');
  assert.equal(judgeExpectation(births, pairs((_, w) => noise(w), (w) => (w % 2 ? 11 : 9))).verdict, 'not shown');
  assert.equal(judgeExpectation(births, more).z > 0, true);
  assert.equal(counterOf({ a: { b: 3 } }, 'a.b'), 3);
  assert.equal(counterOf({ a: null }, 'a.b.c'), 0);
  assert.match(idleReason(pairs(() => 1), []), /does nothing/);
  assert.match(idleReason(pairs(() => 1.1), [births]), /never goes up/);
  assert.equal(idleReason(pairs(() => 1.1), [{ ...births, rare: true }]), null);
  assert.equal(sameWhereKnown({ a: [1, { b: 2 }] }, { a: [1, { b: 2, added: 5 }], more: 1 }), true);
  assert.equal(sameWhereKnown({ a: [1, 2] }, { a: [1, 2, 3] }), false);
  assert.equal(sameWhereKnown({ a: 1 }, {}), false);
}

// The check file and the command line.
function fileContracts(folder) {
  const file = path.join(folder, 'check.json');
  const read = (check) => { fs.writeFileSync(file, JSON.stringify(check)); return readCheck(file); };
  const good = { name: 'suits', set: ['health.warmth.suitYears=1.4'], expect: [{ counter: 'summary.births', direction: 'down' }] };
  assert.deepEqual(read(good).set, good.set);
  assert.throws(() => read({ ...good, set: ['health.warmth.suitYear=1'] }), /not in config\.json/);
  assert.throws(() => read({ ...good, set: ['health.warmth.suitYears=1.5'] }), /leaves the config as it is/);
  assert.throws(() => read({ ...good, set: [] }), /at least one/);
  assert.throws(() => read({ ...good, set: ['castes.quotas.guards=0.2'] }), /lever guards/);
  assert.throws(() => read({ ...good, name: '../x' }), /"name"/);
  assert.throws(() => read({ ...good, expects: [] }), /unknown key expects/);
  assert.throws(() => read({ ...good, expect: [{ counter: 'a', direction: 'more' }] }), /expectation/);
  assert.equal(parseArgs(['x.json', '--workers', '3']).workers, '3');
  assert.throws(() => parseArgs([]), /check file/);
  assert.throws(() => parseArgs(['x.json', '--reference']), /check file/);
  assert.throws(() => parseArgs(['x.json', '--fast']), /unknown argument/);
}

// The command itself on four short games, everything written in a scratch folder.
async function commandContracts(folder) {
  const rule = { ...RULE, games: 12, stride: 6, ticks: 200, firstWorlds: [0], replays: [['council', 1]],
    fingerprint: ['--seeds', '101', '--checkpoints', '100'],
    windows: [{ name: 'a season', from: 0, to: 0.25, judges: ['council', 'champion'] }] };
  const log = [];
  const run = (check, extra = {}) => {
    const checkFile = check ? path.join(folder, `${check.name}.json`) : null;
    if (check) fs.writeFileSync(checkFile, JSON.stringify(check));
    return runCheck({ checkFile, workers: 4, rule, log: (line) => log.push(line), cacheDir: path.join(folder, 'cache'), runsDir: path.join(folder, 'runs'), ...extra });
  };
  const { reference } = await run(null);
  assert.equal(reference.results.length, 4);
  // A setting nothing reads in the first season.
  const idle = await run({ name: 'idle', set: ['endgame.lode.reserve=99999999'] });
  assert.equal(idle.verdict, 'STOP');
  assert.match(idle.advice, /does nothing/);
  const stockpile = await run({ name: 'thirst', set: ['consumption.waterRelief=0.2'], expect: [{ counter: 'summary.births', direction: 'up', rare: true }] });
  assert.equal(stockpile.untouched, 'identical to the reference');
  assert.ok(['GO ON', 'STOP', 'NOT PROVED', 'LEADERS DISAGREE'].includes(stockpile.verdict));
  assert.deepEqual(fs.readdirSync(stockpile.folder).sort(), ['check.json', 'report.json', 'variant.json']);
  await assert.rejects(run({ name: 'typo', set: ['consumption.waterRelief=0.2'], expect: [{ counter: 'summary.birth', direction: 'up' }] }), /no game row holds/);
  // The recorded game made different: refused before any verdict, then accepted as the new reference on request.
  const file = path.join(folder, 'cache', 'reference.json');
  const other = JSON.parse(fs.readFileSync(file, 'utf8'));
  other.results[3].seasons[0].pop += 1;
  fs.writeFileSync(file, JSON.stringify(other));
  const changed = await run({ name: 'changed', set: ['consumption.waterRelief=0.2'] });
  assert.equal(changed.verdict, 'GAME CHANGED');
  assert.match(changed.advice, /council's game on world/);
  other.fingerprint[0].marks[0].state = 'x';
  fs.writeFileSync(file, JSON.stringify(other));
  assert.match((await run({ name: 'changed', set: ['consumption.waterRelief=0.2'] })).advice, /fingerprint/);
  const renewed = await run({ name: 'changed', set: ['consumption.waterRelief=0.2'] }, { newReference: true });
  assert.notEqual(renewed.verdict, 'GAME CHANGED');
  assert.match(renewed.untouched, /not checked/);
}

async function main() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nodedwarves-change-check-'));
  try {
    windowContracts();
    verdictContracts();
    fileContracts(folder);
    await commandContracts(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  console.log('Change check: PASS rule, leaders, counters, check file, reference reuse and refusal');
}

main().catch((error) => { console.error(error); process.exit(1); });
