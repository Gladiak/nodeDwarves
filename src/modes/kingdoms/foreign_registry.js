'use strict';

// Promotion, archive and rollback of the promoted foreign policy (blueprint 11 step 5, M6-M7). The promoted
// policy is one file (`kingdoms.foreign.policyPath`); every policy that was ever promoted stays in the archive
// by hash (`historyDir`, so saved worlds reload theirs), and `registry.jsonl` beside the promoted file records
// each promotion and rollback in order. A rollback restores the policy the latest promotion replaced (the rules
// when there was none: the promoted file is removed) and appends its own line; playing the same seed with the
// restored policy gives the same world as before the promotion.

const fs = require('node:fs');
const path = require('node:path');
const { foreignPaths, loadForeignPolicy } = require('./foreign_policy');

// The registry's lines, oldest first (an absent registry is empty).
function readRegistry(config) {
  const file = registryPath(config);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
}

function registryPath(config) {
  return path.join(path.dirname(foreignPaths(config).promoted), 'registry.jsonl');
}

// The promoted policy's hash, or 'rules' when none is promoted.
function promotedHash(config) {
  const { promoted } = foreignPaths(config);
  return fs.existsSync(promoted) ? loadForeignPolicy(promoted).sha256 : 'rules';
}

function appendRegistry(config, record) {
  const file = registryPath(config);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

// Archive a policy file by its hash; returns the hash.
function archivePolicy(config, file) {
  const policy = loadForeignPolicy(file);
  const { history } = foreignPaths(config);
  fs.mkdirSync(history, { recursive: true });
  const target = path.join(history, `${policy.sha256}.json`);
  if (!fs.existsSync(target)) fs.copyFileSync(file, target);
  return policy.sha256;
}

// Promote a policy file: the previous promoted policy (if any) and the candidate are archived, the candidate
// becomes the promoted file and the verdict is recorded with what it replaced.
function promoteForeignPolicy(config, file, verdict = {}, date = new Date().toISOString()) {
  const { promoted } = foreignPaths(config);
  const previous = promotedHash(config);
  if (previous !== 'rules') archivePolicy(config, promoted);
  const candidate = archivePolicy(config, file);
  fs.mkdirSync(path.dirname(promoted), { recursive: true });
  fs.copyFileSync(file, `${promoted}.tmp`);
  fs.renameSync(`${promoted}.tmp`, promoted);
  const record = { date, action: 'promote', candidate, replaced: previous, ...verdict };
  appendRegistry(config, record);
  return record;
}

// Restore what the promoted policy replaced. Throws when nothing is promoted or the registry does not know the
// promoted policy's predecessor, or when the predecessor is missing from the archive.
function rollbackForeignPolicy(config, date = new Date().toISOString()) {
  const { promoted, history } = foreignPaths(config);
  const current = promotedHash(config);
  if (current === 'rules') throw new Error('No promoted foreign policy to roll back.');
  const promotion = readRegistry(config).filter((line) => line.action === 'promote' && line.candidate === current).at(-1);
  if (!promotion) throw new Error(`The registry does not record the promotion of ${current.slice(0, 12)}.`);
  archivePolicy(config, promoted);
  if (promotion.replaced === 'rules') {
    fs.rmSync(promoted);
  } else {
    const source = path.join(history, `${promotion.replaced}.json`);
    if (!fs.existsSync(source)) throw new Error(`Policy ${promotion.replaced.slice(0, 12)} is missing from the archive.`);
    if (loadForeignPolicy(source).sha256 !== promotion.replaced) throw new Error('The archived policy does not match its hash.');
    fs.copyFileSync(source, `${promoted}.tmp`);
    fs.renameSync(`${promoted}.tmp`, promoted);
  }
  const record = { date, action: 'rollback', from: current, to: promotion.replaced };
  appendRegistry(config, record);
  return record;
}

module.exports = { archivePolicy, promoteForeignPolicy, promotedHash, readRegistry, registryPath, rollbackForeignPolicy };
