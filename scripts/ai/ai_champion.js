#!/usr/bin/env node
'use strict';

// Champion archive and rollback (STRATEGY.md step A3). Every promotion first copies the current champion
// (policy_best.json, .state.pt, .meta.json) into <models>/history/<time>_<sha>/, a git-ignored stack;
// `npm run ai:rollback` restores the newest archived champion, keeps the replaced one aside as
// <time>_<sha>_rolledback (outside the stack) and records the rollback in the candidate registry.
//
//   node scripts/ai/ai_champion.js --list                  (npm run ai:rollback -- --list)
//   node scripts/ai/ai_champion.js --rollback [--models <dir>] [--registry <file>]   (npm run ai:rollback)

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_TARGET = path.join(ROOT, 'models', 'policy_best.json');
const SUFFIXES = ['.json', '.state.pt', '.meta.json'];

const stem = (target) => target.replace(/\.json$/, '');
const historyDir = (target) => path.join(path.dirname(target), 'history');
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const shaOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8);

// Copy a file atomically (temporary name, then rename).
function copyAtomic(from, to) {
  const tmp = `${to}.${process.pid}.tmp`;
  fs.copyFileSync(from, tmp);
  fs.renameSync(tmp, to);
}

// Copy the champion files that exist into `dir` (named policy_best.*).
function copyChampion(target, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const suffix of SUFFIXES) {
    const file = `${stem(target)}${suffix}`;
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, `policy_best${suffix}`));
  }
}

// Archive the current champion before it is replaced; returns the archive folder (null without champion).
function archiveChampion(target = DEFAULT_TARGET, suffix = '') {
  if (!fs.existsSync(target)) return null;
  const dir = path.join(historyDir(target), `${stamp()}_${shaOf(target)}${suffix}`);
  copyChampion(target, dir);
  return dir;
}

// Archived champions that a rollback can restore, oldest first.
function listArchive(target = DEFAULT_TARGET) {
  const dir = historyDir(target);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => !name.endsWith('_rolledback') && fs.existsSync(path.join(dir, name, 'policy_best.json')))
    .sort().map((name) => path.join(dir, name));
}

// Name of the run that produced a champion, from its meta (null when unknown).
function championName(metaFile) {
  if (!fs.existsSync(metaFile)) return null;
  const { shortName } = require('./ai_registry');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  return meta.policy ? shortName(meta.policy) : null;
}

// Restore the newest archived champion. Returns { restored, replaced } names.
function rollback(target = DEFAULT_TARGET, registryFile = null) {
  const archive = listArchive(target);
  if (!archive.length) throw new Error(`no archived champion in ${path.relative(ROOT, historyDir(target)) || historyDir(target)}`);
  const source = archive[archive.length - 1];
  const replaced = championName(`${stem(target)}.meta.json`) || 'unknown';
  archiveChampion(target, '_rolledback');
  for (const suffix of SUFFIXES) {
    const from = path.join(source, `policy_best${suffix}`);
    const to = `${stem(target)}${suffix}`;
    if (fs.existsSync(from)) copyAtomic(from, to);
    else if (fs.existsSync(to)) fs.rmSync(to);
  }
  fs.rmSync(source, { recursive: true, force: true });
  const restored = championName(`${stem(target)}.meta.json`) || 'unknown';
  const registry = require('./ai_registry');
  const at = new Date().toISOString();
  registry.recordEntry({ v: 1, key: crypto.createHash('sha256').update(`rollback|${at}`).digest('hex').slice(0, 16),
    recordedAt: at, source: 'rollback', kind: 'rollback', name: restored, replaced, verdict: 'rollback' },
  registryFile || registry.REGISTRY_FILE);
  return { restored, replaced };
}

module.exports = { archiveChampion, listArchive, rollback, copyAtomic, historyDir };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const value = (flag) => (argv.includes(flag) ? path.resolve(argv[argv.indexOf(flag) + 1]) : null);
  const models = value('--models');
  const target = models ? path.join(models, 'policy_best.json') : DEFAULT_TARGET;
  try {
    if (argv.includes('--list')) {
      const archive = listArchive(target);
      if (!archive.length) console.log('[champion] no archived champion yet (the first promotion of ai:promote or ai:train creates one)');
      archive.forEach((dir) => console.log(`[champion] ${path.basename(dir)}  ${championName(path.join(dir, 'policy_best.meta.json')) || '?'}`));
    } else if (argv.includes('--rollback')) {
      const { restored, replaced } = rollback(target, value('--registry'));
      console.log(`[champion] rolled back: ${restored} is the champion again (replaced ${replaced}, kept aside in history/)`);
    } else {
      console.error('usage: node scripts/ai/ai_champion.js --rollback | --list [--models <dir>] [--registry <file>]');
      process.exit(1);
    }
  } catch (error) {
    console.error(`[champion] ${error.message}`);
    process.exit(1);
  }
}
