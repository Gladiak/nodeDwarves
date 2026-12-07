'use strict';

// Shards of a long contract suite (`TEST_SHARD=k/n`, set by scripts/test/run_all.js): process k of n plays only
// its share of the cases or sections, so n processes share the suite. Every case or section must
// stand on its own (its own config, state and seeded RNG, or shared fixtures built lazily), so it passes or
// fails the same way in any shard. Without TEST_SHARD everything runs. Cases are dealt round the shards by
// position; sections by their expected seconds. `TEST_TIMES=1` prints each section's duration, to set them.

const shard = (() => {
  const match = /^(\d+)\/(\d+)$/.exec(String(process.env.TEST_SHARD || ''));
  return match && Number(match[2]) > 1 ? { index: Number(match[1]), count: Number(match[2]) } : null;
})();

// Whether the case or section at `position` belongs to this process.
function inShard(position) {
  return !shard || position % shard.count === shard.index;
}

// Short label of this process's shard, '' when unsharded.
function shardLabel() {
  return shard ? `shard ${shard.index + 1}/${shard.count}` : '';
}

// Shard of each section: longest first into the least loaded shard, by the seconds each section is expected to
// take (the third item, 1 when missing); a pure function of the list, so every process agrees.
function assignShards(sections, count) {
  const load = new Array(count).fill(0);
  const owner = new Array(sections.length);
  const order = sections.map((section, position) => position)
    .sort((a, b) => (Number(sections[b][2]) || 1) - (Number(sections[a][2]) || 1) || a - b);
  for (const position of order) {
    let target = 0;
    for (let index = 1; index < count; index += 1) if (load[index] < load[target]) target = index;
    owner[position] = target;
    load[target] += Number(sections[position][2]) || 1;
  }
  return owner;
}

// Run the [name, fn, seconds] sections of this shard in list order (fn may be async); returns the names run.
async function runSections(sections) {
  const owner = shard ? assignShards(sections, shard.count) : null;
  const ran = [];
  for (let position = 0; position < sections.length; position += 1) {
    if (owner && owner[position] !== shard.index) continue;
    const [name, fn] = sections[position];
    const started = process.hrtime.bigint();
    await fn();
    if (process.env.TEST_TIMES === '1') {
      process.stderr.write(`[section] ${name} ${(Number(process.hrtime.bigint() - started) / 1e9).toFixed(1)}s\n`);
    }
    ran.push(name);
  }
  return ran;
}

module.exports = { shard, inShard, shardLabel, assignShards, runSections };
