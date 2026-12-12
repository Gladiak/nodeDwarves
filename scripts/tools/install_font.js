#!/usr/bin/env node
'use strict';

// Install the map's font (`display.font`, DejaVu Sans Mono, E254) for the current user, without administrator rights:
// macOS `~/Library/Fonts`, Linux `~/.local/share/fonts` (then `fc-cache`), Windows
// `%LOCALAPPDATA%\Microsoft\Windows\Fonts` with its per-user registry entry. A terminal draws with the font its profile
// names, never one a program asks for: the script ends by telling where to choose it. A file already there with the
// same bytes is left alone, a different file of the same name only replaced with `--force`.
//   npm run font:install [-- --check] [-- --uninstall] [-- --force] [-- --dir <folder>]
// `--dir` installs into another folder and skips the registry and the font cache (tests).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const WINDOWS_FONTS_KEY = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts';

// Command-line options.
function parseArgs(argv) {
  const options = { check: false, uninstall: false, force: false, dir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') options.check = true;
    else if (arg === '--uninstall') options.uninstall = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--dir') options.dir = path.resolve(String(argv[++i] || ''));
    else if (arg.startsWith('--dir=')) options.dir = path.resolve(arg.slice(6));
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

// The shipped font files from config.json: name, style and absolute path of each.
function shippedFaces(config) {
  const font = config.display && config.display.font;
  if (!font || !font.files) throw new Error('config.json has no display.font');
  return Object.entries(font.files).map(([style, file]) => ({
    style, family: String(font.family), source: path.join(ROOT, file), name: path.basename(file),
  }));
}

// The per-user font folder of this system.
function userFontDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Fonts');
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(local, 'Microsoft', 'Windows', 'Fonts');
  }
  const data = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(data, 'fonts');
}

// SHA-256 of a file, or null when it does not exist.
function fileHash(file) {
  if (!fs.existsSync(file)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// What is in the folder for each face: missing, installed (same bytes) or different (another file of that name).
function faceStatus(face, dir) {
  const target = path.join(dir, face.name);
  const installed = fileHash(target);
  if (!installed) return { ...face, target, status: 'missing' };
  return { ...face, target, status: installed === fileHash(face.source) ? 'installed' : 'different' };
}

// Registry name Windows lists a per-user font under.
function registryName(face) {
  return `${face.family}${face.style === 'regular' ? '' : ` ${face.style[0].toUpperCase()}${face.style.slice(1)}`} (TrueType)`;
}

// Register or unregister a per-user font on Windows; a failure is reported, not fatal.
function windowsRegistry(face, add) {
  const args = add
    ? ['add', WINDOWS_FONTS_KEY, '/v', registryName(face), '/t', 'REG_SZ', '/d', face.target, '/f']
    : ['delete', WINDOWS_FONTS_KEY, '/v', registryName(face), '/f'];
  const result = spawnSync('reg', args, { stdio: 'ignore' });
  return result.status === 0;
}

// Refresh fontconfig's cache on Linux when it is there.
function refreshFontCache(dir) {
  const result = spawnSync('fc-cache', ['-f', dir], { stdio: 'ignore' });
  return result.status === 0;
}

// Where to choose the font in the terminal the script runs in.
function terminalHint(family, env = process.env) {
  const program = env.TERM_PROGRAM || '';
  if (program === 'iTerm.app') return `iTerm2: Settings > Profiles > Text > Font: ${family}.`;
  if (program === 'Apple_Terminal') return `Terminal: Settings > Profiles > Text > Font > Change: ${family}.`;
  if (program === 'vscode') return `VS Code: set "terminal.integrated.fontFamily" to "${family}".`;
  if (program === 'WezTerm') return `WezTerm: font = wezterm.font("${family}") in .wezterm.lua.`;
  if (env.WT_SESSION) return `Windows Terminal: Settings > Profiles > Defaults > Appearance > Font face: ${family}.`;
  if (env.KITTY_WINDOW_ID) return `kitty: font_family ${family} in kitty.conf.`;
  if (env.ALACRITTY_SOCKET || env.ALACRITTY_LOG) return `Alacritty: font.normal.family = "${family}" in alacritty.toml.`;
  return `Choose "${family}" as the font in your terminal's profile or preferences.`;
}

// Install, check or remove the shipped faces; returns the report lines and an exit code.
function run(options, config, context = {}) {
  const platform = context.platform || process.platform;
  const dir = options.dir || userFontDir(platform, context.env || process.env, context.home || os.homedir());
  const system = !options.dir;
  const faces = shippedFaces(config).map((face) => faceStatus(face, dir));
  const lines = [];
  let code = 0;
  const family = faces[0] ? faces[0].family : '';
  if (options.check) {
    for (const face of faces) lines.push(`${face.name}: ${face.status} (${face.target})`);
    return { lines, code: faces.every((face) => face.status === 'installed') ? 0 : 1, faces };
  }
  if (options.uninstall) {
    for (const face of faces) {
      if (face.status !== 'installed') { lines.push(`${face.name}: not installed by NodeDwarves, left alone`); continue; }
      fs.unlinkSync(face.target);
      if (system && platform === 'win32') windowsRegistry(face, false);
      lines.push(`${face.name}: removed from ${dir}`);
    }
    if (system && platform === 'linux') refreshFontCache(dir);
    return { lines, code, faces };
  }
  fs.mkdirSync(dir, { recursive: true });
  let copied = 0;
  for (const face of faces) {
    if (face.status === 'installed') { lines.push(`${face.name}: already installed in ${dir}`); continue; }
    if (face.status === 'different' && !options.force) {
      lines.push(`${face.name}: another file of that name is in ${dir}, kept (run again with --force to replace it)`);
      code = 1;
      continue;
    }
    fs.copyFileSync(face.source, face.target);
    copied += 1;
    if (system && platform === 'win32' && !windowsRegistry(face, true)) {
      lines.push(`${face.name}: copied, but the registry entry failed; open the file and choose Install`);
      code = 1;
      continue;
    }
    lines.push(`${face.name}: installed in ${dir}`);
  }
  if (copied && system && platform === 'linux' && !refreshFontCache(dir)) {
    lines.push('fc-cache was not found: log out and back in, or run fc-cache -f, if the font does not show up');
  }
  lines.push('');
  lines.push(`Now choose the font in your terminal (a terminal draws with the font of its profile; restart it if the font is not listed):`);
  lines.push(`  ${terminalHint(family, context.env || process.env)}`);
  lines.push('In the game, Options > Map glyphs: Extended (the default) draws trees, houses, shaded mountains and rounded'
    + ' rivers with it; Classic keeps the DOS characters for terminals without it.');
  return { lines, code, faces };
}

// Entry point.
function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write('npm run font:install [-- --check | --uninstall | --force | --dir <folder>]\n');
    return;
  }
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const result = run(options, config);
  process.stdout.write(`${result.lines.join('\n')}\n`);
  process.exitCode = result.code;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { run, userFontDir, registryName, terminalHint, shippedFaces };
