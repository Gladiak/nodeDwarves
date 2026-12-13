'use strict';

// The desktop app's packages (DESKTOP.md step 10): `npm --prefix desktop run dist` (or `npm run desktop:dist` from
// the top level) stages the files the app runs from in `desktop/dist/app` (the game's code, config, languages, font,
// icon and promoted policy, and the window) and builds them with electron-builder into `desktop/dist/out`: a `.dmg`
// for macOS (Apple silicon and Intel), an `.exe` installer for Windows and an `.AppImage` for Linux.
// `--mac`, `--win`, `--linux` build only those; `--dir` leaves the unpacked apps without installers.
// The release workflow builds each Mac architecture with `--arm64` or `--x64`.

const fs = require('fs');
const path = require('path');

const DESKTOP = __dirname;
const ROOT = path.resolve(DESKTOP, '..');
const STAGE = path.join(DESKTOP, 'dist', 'app');
const OUT = path.join(DESKTOP, 'dist', 'out');

// What the app needs from the project, as paths from its root. The game writes nothing here once installed:
// saves, preferences, Chronicles and map pictures go to the user's data folder (`desktop/main.js`).
const GAME_FILES = [
  'app.js',
  'config.json',
  'src',
  'locales',
  'assets/fonts',
  'assets/nodedwarves-icon.png',
  'models/policy_best.json',
  'scripts/tools/export_map.js',
];
const DESKTOP_FILES = [
  'main.js', 'game.js', 'host.js', 'preload.js', 'smoke.js', 'export_runner.js', 'offscreen_browser.js', 'renderer',
];

// Copies the app's files into a clean stage with a package.json of its own.
function stage() {
  fs.rmSync(STAGE, { recursive: true, force: true });
  const copy = (from, to) => fs.cpSync(from, to, {
    recursive: true,
    filter: (source) => path.basename(source) !== '.DS_Store',
  });
  for (const file of GAME_FILES) copy(path.join(ROOT, file), path.join(STAGE, file));
  for (const file of DESKTOP_FILES) copy(path.join(DESKTOP, file), path.join(STAGE, 'desktop', file));
  const game = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  // The game's version names its saves (src/session/game_version.js); the app carries no dependency at all.
  const manifest = {
    name: 'nodedwarves',
    productName: 'NodeDwarves',
    version: game.version,
    description: 'A dwarf colony that lives and grows on its own, in a window.',
    main: 'desktop/main.js',
    license: game.license,
    // The publisher Windows shows and the Linux desktop entry the window belongs to.
    author: { name: 'NodeDwarves' },
    desktopName: 'nodedwarves.desktop',
  };
  fs.writeFileSync(path.join(STAGE, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

// Keep the app's files accessible to its worker threads and map export.
function builderConfig(macArchitectures) {
  const desktop = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'));
  return {
    appId: 'io.nodedwarves.app',
    productName: 'NodeDwarves',
    copyright: 'NodeDwarves',
    electronVersion: desktop.devDependencies.electron,
    directories: { app: STAGE, output: OUT },
    asar: false,
    npmRebuild: false,
    artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
    mac: {
      target: [{ target: 'dmg', arch: macArchitectures }],
      icon: path.join(ROOT, 'assets', 'nodedwarves-icon.icns'),
      category: 'public.app-category.simulation-games',
      identity: '-',
      forceCodeSigning: true,
      hardenedRuntime: false,
      notarize: false,
    },
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      icon: path.join(ROOT, 'assets', 'nodedwarves-icon.png'),
    },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true },
    linux: {
      target: [{ target: 'AppImage', arch: ['x64'] }],
      icon: path.join(ROOT, 'assets', 'nodedwarves-icon.png'),
      category: 'Game',
      syncDesktopName: true,
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const chosen = ['mac', 'win', 'linux'].filter((os) => args.includes(`--${os}`));
  const systems = chosen.length ? chosen : ['mac', 'win', 'linux'];
  const requestedMacArchitectures = ['arm64', 'x64'].filter((arch) => args.includes(`--${arch}`));
  const macArchitectures = requestedMacArchitectures.length ? requestedMacArchitectures : ['arm64', 'x64'];
  const manifest = stage();
  console.log(`Staged NodeDwarves ${manifest.version} in ${path.relative(ROOT, STAGE)}`);
  const builder = require('electron-builder');
  const { Platform } = builder;
  const platforms = { mac: Platform.MAC, win: Platform.WINDOWS, linux: Platform.LINUX };
  const config = builderConfig(macArchitectures);
  if (args.includes('--dir')) for (const os of systems) config[os].target = config[os].target.map((target) => ({ ...target, target: 'dir' }));
  const targets = new Map();
  for (const os of systems) for (const [platform, archs] of platforms[os].createTarget(null)) targets.set(platform, archs);
  // Never published from here (electron-builder would on a CI tag): the release workflow attaches the packages.
  const files = await builder.build({ targets, config, projectDir: STAGE, publish: 'never' });
  for (const file of files) console.log(`Built ${path.relative(ROOT, file)}`);
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
