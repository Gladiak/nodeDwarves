"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const puppeteer = require("puppeteer");
const config = require("../../config.json");
const packageInfo = require("../../package.json");
const { createInitialState } = require("../../src/state");
const { buildRuntime } = require("../../src/runtime");
const { renderFrame } = require("../../src/render");
const { updateSeason } = require("../../src/simulation/season");
const { stepState } = require("../../src/simulation");
const { normalizeDayNight } = require("../../src/render/map/day_night");

// Paper sizes in millimetres (portrait), for --paper.
const PAPER_MM = {
  a0: [841, 1189],
  a1: [594, 841],
  a2: [420, 594],
  a3: [297, 420],
  a4: [210, 297],
};

// Map rows of an export sized by --resolution or --paper when neither --fontPx nor --scale is given.
const EXPORT_DEFAULT_ROWS = 90;
const EXPORT_DEFAULT_BACKGROUND = "#24273a";
const EXPORT_DEFAULT_FOREGROUND = "#cad3f5";
const EXPORT_ANSI_16_PALETTE = [
  [73, 77, 100],
  [237, 135, 150],
  [166, 218, 149],
  [238, 212, 159],
  [138, 173, 244],
  [245, 189, 230],
  [139, 213, 202],
  [165, 173, 203],
  [91, 96, 120],
  [236, 116, 134],
  [140, 207, 127],
  [225, 198, 130],
  [120, 161, 246],
  [242, 169, 221],
  [99, 203, 192],
  [184, 192, 224],
];
const EXPORT_TERRAIN_PALETTE = {
  terrain_cherry: "#9b7bbd",
  terrain_fertile: "#6fae97",
  terrain_fertile_autumn: "#a6895f",
  terrain_fertile_spring: "#6cab8c",
  terrain_fertile_summer: "#6fae97",
  terrain_fertile_winter: "#cfd6db",
  terrain_food: "#cdb56e",
  terrain_food_autumn: "#a6895f",
  terrain_food_spring: "#6fae97",
  terrain_food_summer: "#cdb56e",
  terrain_food_winter: "#d9dde1",
  terrain_forest: "#6cab8c",
  terrain_forest_autumn: "#a6895f",
  terrain_forest_dense: "#4f7f6a",
  terrain_forest_dense_autumn: "#8a6b45",
  terrain_forest_dense_spring: "#5f8f78",
  terrain_forest_dense_summer: "#5f8f78",
  terrain_forest_dense_winter: "#7a7d84",
  terrain_forest_spring: "#6cab8c",
  terrain_forest_summer: "#86a96a",
  terrain_forest_winter: "#cfd6db",
  terrain_hill: "#bfb69a",
  terrain_hill_pronounced: "#b39a5f",
  terrain_lake: "#5f9fb8",
  terrain_mountain: "#d9dde1",
  terrain_mountain_high: "#ffffff",
  terrain_mountain_medium: "#b8bcc2",
  terrain_pasture: "#b3a88e",
  terrain_pasture_depleted: "#8f866f",
  terrain_plain: "#6cab8c",
  terrain_plain_autumn: "#bfb69a",
  terrain_plain_spring: "#6cab8c",
  terrain_plain_summer: "#6fae97",
  terrain_plain_winter: "#b9cfc6",
  terrain_river: "#5a8fc9",
  terrain_stone: "#b8bcc2",
};

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  printUsage();
  process.exit(0);
}

const CRC_TABLE = buildCrcTable();

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});

// Function: main.
async function main() {
  const scale = Math.max(1, Number(args.scale || 2));
  const baseFontSize = Math.max(6, Number(args.fontSize || 14));
  const lineHeightRatio = clampNumber(Number(args.lineHeight || 1.2), 1, 2.5);
  const fontFamily = String(
    args.font ||
      'Menlo, Monaco, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace',
  );
  // --resolution=WxH (pixels) or --paper=a3 [--dpi=300] [--portrait]: the PNG comes out exactly that
  // size. Without --width/--height the map gets as many cells as fit: rows of --fontPx pixels, or at an
  // explicit --scale, or by default about --rows (90) rows at any resolution, so more pixels mean
  // sharper glyphs over the same share of the world rather than bigger ones.
  const resolution = resolveResolution(args);
  const cellsGiven = (args.width ?? args.w) !== undefined && (args.height ?? args.h) !== undefined;
  const fitted = resolution && !cellsGiven
    ? await fitCellsToResolution(resolution, {
      baseFontSize,
      lineHeightRatio,
      fontFamily,
      fontPx: args.fontPx !== undefined ? Number(args.fontPx) : null,
      scale: args.scale !== undefined ? scale : null,
      rows: args.rows !== undefined ? Number(args.rows) : EXPORT_DEFAULT_ROWS,
    })
    : null;
  const width = normalizeDimension(
    fitted ? fitted.columns : (args.width ?? args.w ?? config.display.width),
    "width",
  );
  const height = normalizeDimension(
    fitted ? fitted.rows : (args.height ?? args.h ?? config.display.height),
    "height",
  );
  const count = normalizeCount(args.count ?? 1);
  const outputDir = String(args.outDir || "maps");
  const background = parseHexColor(
    String(args.background || EXPORT_DEFAULT_BACKGROUND),
    {
      r: 36,
      g: 39,
      b: 58,
      css: "rgb(36, 39, 58)",
    },
  );
  const foreground = parseHexColor(
    String(args.foreground || EXPORT_DEFAULT_FOREGROUND),
    {
      r: 202,
      g: 211,
      b: 245,
      css: "rgb(202, 211, 245)",
    },
  );
  const seasonInput = args.season ? String(args.season).toLowerCase() : null;
  const allSeasons =
    args.allSeasons === true
    || String(args.seasons || "").toLowerCase() === "all"
    || seasonInput === "all";
  // Default 1: the end of the season, when its colours have spread over the whole map (the seasonal
  // transition runs patch by patch through the season).
  const seasonProgress =
    args.seasonProgress !== undefined ? Number(args.seasonProgress) : 1;
  const snapshot = loadExportSnapshot(args.state);
  const includeStructures =
    args.includeStructures === true
    || (snapshot && (Array.isArray(snapshot.structures) || snapshot.roads));
  const seedOverride = args.seed !== undefined ? Number(args.seed) : null;
  const seeds = buildSeedList(count, seedOverride);
  // --ticks: play the colony (council, no policy) for this many ticks before drawing, so fields,
  // buildings and roads stand on the map; every season export then follows the same colony forward.
  const playTicks = Math.max(0, Math.floor(Number(args.ticks || 0)));
  // --time=day|night|both (default both): the night version is the same map at the middle of the night,
  // lit by its villages, buildings and roads (surface layers only; none when display.day_night is off).
  const times = resolveTimes(args.time);
  const seasonList = resolveSeasonList(config, seasonInput, allSeasons);
  const underrealmOverrides = resolveUnderrealmExportOverrides(config, args, snapshot);
  const layerSpecs = resolveLayerSpecs(
    config,
    args,
    snapshot,
    underrealmOverrides,
  );
  const totalExports = Math.max(
    1,
    seeds.length * seasonList.length * layerSpecs.length * times.length,
  );
  let exportIndex = 0;
  // Batch numbering counts maps (seed x season x layer), not their day and night versions.
  let mapIndex = 0;
  const mapTotal = Math.max(1, seeds.length * seasonList.length * layerSpecs.length);

  for (let index = 0; index < seeds.length; index += 1) {
    // One played colony per seed, carried from season to season.
    let played = null;
    for (const seasonName of seasonList) {
      const exportConfig = buildExportConfig(config, {
        width,
        height,
        seedOverride: seeds[index],
      });

      const runtime = buildRuntime(exportConfig.display, {
        columns: exportConfig.display.width,
        rows: exportConfig.display.height,
      });
      const outputWidth = runtime.totalWidth;
      const outputHeight = runtime.totalHeight;

      const seasonInfo = resolveSeasonTick(
        exportConfig,
        seasonName,
        seasonProgress,
      );
      let state;
      if (playTicks > 0) {
        if (!played) {
          played = createPlayedColony(exportConfig, runtime, seeds[index]);
        }
        // With a season asked for, play on to that point of the year; otherwise to the first settled spring
        // or summer (its transition finished) at or after --ticks, so no part of the map is between seasons.
        const target = seasonInput || allSeasons
          ? nextSeasonTick(
            exportConfig,
            seasonInfo.tick,
            Math.max(playTicks, played.state.tick + 1),
          )
          : nextSettledTick(exportConfig, playTicks, seasonProgress);
        playColony(played, exportConfig, runtime, target);
        state = renderView(played);
        if (!seasonInput && !allSeasons) {
          const current = state.season && typeof state.season === "object" ? state.season.name : state.season;
          if (current) seasonInfo.name = String(current).toLowerCase();
        }
      } else {
        state = createInitialState(exportConfig, runtime);
        state.tick = seasonInfo.tick;
        updateSeason(state, exportConfig);
      }

      if (snapshot) {
        applyExportSnapshot(state, snapshot, exportConfig.symbols || {});
      }

      applyUnderrealmExportOverrides(state, underrealmOverrides);
      stripNonMapEntities(state, { includeStructures: includeStructures || playTicks > 0 });

      for (const layerSpec of layerSpecs) {
        applyLayerSelection(state, layerSpec);
        const renderedTerrain = getRenderedTerrain(state, layerSpec);
        for (const timeOfDay of times) {
          const nightView = timeOfDay === "night" ? nightRenderView(state, exportConfig, layerSpec) : null;
          if (timeOfDay === "night" && !nightView) {
            continue;
          }
          const frame = nightView
            ? renderFrame(nightView, exportConfig, runtime, { animationMs: 0 })
            : renderFrame(state, exportConfig, runtime);
          const pageBackground = nightView ? nightBackgroundColor(exportConfig, background) : background;
          const lines = normalizeFrameLines(frame, outputHeight);

          const parsed = parseAnsiLines(lines, {
            defaultColor: foreground,
            width: outputWidth,
          });

          const pngResult = await renderToPng(parsed, {
            width,
            height,
            scale,
            baseFontSize,
            lineHeightRatio,
            fontFamily,
            background: pageBackground,
            foreground,
            columns: outputWidth,
            rows: outputHeight,
            resolution,
          });

          const terrainSummary = summarizeTerrain(renderedTerrain);
          const metadata = buildMetadata({
            width,
            height,
            season: state.season,
            terrain: renderedTerrain,
            terrainSummary,
            config: exportConfig,
            tick: state.tick,
            layer: layerSpec,
            render: {
              scale: pngResult.scale || scale,
              ...(resolution ? { resolution: `${resolution.width}x${resolution.height}` } : {}),
              fontSize: baseFontSize,
              lineHeight: lineHeightRatio,
              fontFamily,
              background: pageBackground.css,
              foreground: foreground.css,
            },
          });

          metadata.time = timeOfDay;
          const withMeta = insertTextChunk(
            pngResult.buffer,
            "NodeDwarves",
            JSON.stringify(metadata),
          );
          const svg = renderToSvg(parsed, {
            columns: outputWidth,
            rows: outputHeight,
            baseFontSize,
            lineHeightRatio,
            fontFamily,
            background: pageBackground,
            foreground,
            metrics: pngResult.metrics,
            metadata,
            pixelScale: pngResult.scale || scale,
            canvas: pngResult.canvas || null,
          });
          const outputName = buildTimedName(
            buildLayeredName(
              buildSeasonalName(
                buildBatchName(args.name, mapIndex, mapTotal),
                seasonInfo.name,
                seasonList.length,
              ),
              layerSpec,
              layerSpecs.length,
            ),
            timeOfDay,
          );
          const layerSeed = Number.isFinite(renderedTerrain && renderedTerrain.seed)
            ? renderedTerrain.seed
            : (state.terrain ? state.terrain.seed : 0);
          const layerTag = getLayerTag(layerSpec);
          const layerTagForFile =
            layerSpecs.length > 1 || Number(layerSpec && layerSpec.depth || 0) > 0
              ? layerTag
              : null;
          const pngPath = writeOutput(withMeta, outputDir, outputName, {
            width,
            height,
            season: seasonInfo.name,
            seed: layerSeed,
            layerTag: layerTagForFile,
            resolution,
            timeOfDay,
            format: "png",
          });
          const svgPath = writeOutput(svg, outputDir, outputName, {
            width,
            height,
            season: seasonInfo.name,
            seed: layerSeed,
            layerTag: layerTagForFile,
            resolution,
            timeOfDay,
            format: "svg",
          });

          exportIndex += 1;
          const prefix =
            totalExports > 1 ? `[${exportIndex}/${totalExports}] ` : "";
          if (playTicks > 0) {
            console.log(`${prefix}Colony played to tick ${state.tick} (${played.population} dwarves, ${played.structures} structures).`);
          }
          console.log(`${prefix}Map exported to ${pngPath}`);
          console.log(`${prefix}Map exported to ${svgPath}`);
          console.log(`${prefix}Signature: ${metadata.signature}`);
        }
        mapIndex += 1;
      }
    }
  }
}

// Function: parseArgs.
function parseArgs(argv) {
  const parsed = {};
  for (const arg of argv) {
    if (!arg.startsWith("--")) {
      continue;
    }
    const [key, value] = arg.slice(2).split("=");
    parsed[key] = value === undefined ? true : value;
  }
  return parsed;
}

// Function: printUsage.
function printUsage() {
  console.log(
    "Usage: node scripts/tools/export_map.js --width=120 --height=40 --season=spring",
  );
  console.log("Options:");
  console.log("  --width, --w        Map width (columns).");
  console.log("  --height, --h       Map height (rows).");
  console.log(
    "  --season            Season name (spring, summer, autumn, winter).",
  );
  console.log("                    Use --season=all to export all seasons.");
  console.log("  --seasonProgress    Season progress (0..1, default 1: the season's colours everywhere).");
  console.log("  --allSeasons        Export all seasons (same as --season=all).");
  console.log(
    "  --includeStructures Include structures/roads from a snapshot (no dwarves).",
  );
  console.log("  --state             JSON snapshot with structures/roads.");
  console.log(
    "  --layers            Comma-separated layers: surface,d1,d2 or unlocked/all.",
  );
  console.log(
    "  --underrealmUnlockedDepth  Force unlocked underrealm depth for export.",
  );
  console.log(
    "  --underrealmMaxDepth       Override max underrealm depth bound.",
  );
  console.log("  --seed              Override terrain seed (number).");
  console.log(
    "  --ticks             Play the colony this many ticks first (fields, buildings, roads; no dwarves);",
  );
  console.log(
    "                      without --season it stops at the next settled spring or summer.",
  );
  console.log(
    "  --time              day, night or both (default both: a night version beside every surface map).",
  );
  console.log("  --scale             Render scale multiplier (default 2; with --resolution it sets the glyph size).");
  console.log(
    "  --resolution        Exact PNG size in pixels, e.g. 3840x2160 (cells fitted at --scale).",
  );
  console.log(
    "  --paper             Paper size a0-a4 at --dpi (default 300), landscape unless --portrait.",
  );
  console.log(
    "  --rows              Map rows fitted to --resolution/--paper (default 90; columns follow).",
  );
  console.log(
    "  --fontPx            Row height in output pixels for --resolution/--paper (instead of --rows).",
  );
  console.log("  --fontSize          Base font size in px (default 14).");
  console.log("  --lineHeight        Line height ratio (default 1.2).");
  console.log("  --font              Font family list (CSS format).");
  console.log("  --background        Background color hex (default #24273a).");
  console.log(
    "  --foreground        Default foreground hex (default #cad3f5).",
  );
  console.log(
    "  --count             Number of images to export (default 1).",
  );
  console.log("  --outDir            Output folder (default maps).");
  console.log(
    "  --name              Output filename base (optional).",
  );
  console.log("  --help              Show help.");
  console.log(
    "Outputs PNG + SVG into <outDir>/png and <outDir>/svg (default maps/png, maps/svg).",
  );
}

// Function: normalizeDimension.
function normalizeDimension(value, label) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return Math.floor(numeric);
}

// Function: normalizeCount.
function normalizeCount(value) {
  if (value === undefined || value === null || value === "") {
    return 1;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error(`Invalid count: ${value}`);
  }
  return Math.floor(numeric);
}

// Function: clampNumber.
function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

// Function: parseHexColor.
function parseHexColor(value, fallback) {
  const raw = String(value || "").trim();
  const normalized = raw.startsWith("#") ? raw.slice(1) : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return fallback || { r: 0, g: 0, b: 0, css: "rgb(0, 0, 0)" };
  }
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

// Function: buildSeedList.
function buildSeedList(count, seedOverride) {
  const seeds = [];
  if (Number.isFinite(seedOverride)) {
    const base = Math.floor(seedOverride);
    for (let i = 0; i < count; i += 1) {
      seeds.push(base + i);
    }
    return seeds;
  }
  for (let i = 0; i < count; i += 1) {
    seeds.push(randomSeed());
  }
  return seeds;
}

// Function: randomSeed.
function randomSeed() {
  return crypto.randomInt(0, 2 ** 31);
}

// Function: applyExportPalette.
function applyExportPalette(exportConfig) {
  const display = exportConfig.display || {};
  const colors = display.colors || {};
  const map = colors.map || {};
  for (const [key, value] of Object.entries(EXPORT_TERRAIN_PALETTE)) {
    const ansi = hexToAnsi(value);
    if (ansi) {
      map[key] = ansi;
    }
  }
  colors.map = map;
  display.colors = colors;
  exportConfig.display = display;
}

// Function: hexToAnsi.
function hexToAnsi(value) {
  const raw = String(value || "").trim();
  const normalized = raw.startsWith("#") ? raw.slice(1) : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return null;
  }
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return `\u001b[38;2;${r};${g};${b}m`;
}

// Function: buildBatchName.
function buildBatchName(name, index, total) {
  if (!name || total <= 1) {
    return name;
  }
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  const digits = Math.max(2, String(total).length);
  const suffix = String(index + 1).padStart(digits, "0");
  return ext ? `${base}_${suffix}${ext}` : `${base}_${suffix}`;
}

// The times of day to export: "day", "night" or "both" (the default).
function resolveTimes(value) {
  const picked = value === undefined || value === true ? "both" : String(value).toLowerCase();
  if (picked === "both" || picked === "all") return ["day", "night"];
  if (picked === "day" || picked === "night") return [picked];
  throw new Error(`Unknown time "${value}". Available: day, night, both`);
}

// The night version of a surface map: the same state at the middle of the night of its day (render copy,
// only the tick moves within the day cycle). Null underground or when display.day_night is off.
function nightRenderView(state, exportConfig, layerSpec) {
  if (Number(layerSpec && layerSpec.depth || 0) > 0) return null;
  const settings = normalizeDayNight(exportConfig);
  if (!settings) return null;
  const tick = Math.max(0, Math.floor(Number(state.tick) || 0));
  const phase = tick % settings.cycleTicks;
  const middle = settings.dayTicks + settings.transitionTicks + Math.floor(settings.nightTicks / 2);
  return { ...state, tick: tick - phase + middle };
}

// The page colour of a night export: the night sky behind the map (the theme's night background).
function nightBackgroundColor(exportConfig, fallback) {
  const settings = normalizeDayNight(exportConfig);
  if (!settings) return fallback;
  const [r, g, b] = settings.nightBackground;
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

// "<name>_night" for the night version of a named export.
function buildTimedName(name, timeOfDay) {
  if (!name || timeOfDay !== "night") return name;
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  return ext ? `${base}_night${ext}` : `${base}_night`;
}

// Function: buildSeasonalName.
function buildSeasonalName(name, season, seasonCount) {
  if (!name || seasonCount <= 1) {
    return name;
  }
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  const suffix = String(season || "").toLowerCase();
  if (!suffix) {
    return name;
  }
  return ext ? `${base}_${suffix}${ext}` : `${base}_${suffix}`;
}

// Function: buildLayeredName.
function buildLayeredName(name, layerSpec, layerCount) {
  if (!name || layerCount <= 1) {
    return name;
  }
  const ext = path.extname(name);
  const base = ext ? name.slice(0, -ext.length) : name;
  const suffix = getLayerTag(layerSpec);
  return ext ? `${base}_${suffix}${ext}` : `${base}_${suffix}`;
}

// Function: getLayerTag.
function getLayerTag(layerSpec) {
  const depth = Math.max(0, Math.floor(Number(layerSpec && layerSpec.depth || 0)));
  if (depth <= 0) {
    return "surface";
  }
  return `d${depth}`;
}

// Function: normalizeDepthNumber.
function normalizeDepthNumber(value) {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error(`Invalid depth value: ${value}`);
  }
  return Math.floor(numeric);
}

// Function: normalizeMaxDepthFromState.
function normalizeMaxDepthFromState(state) {
  if (!state || typeof state !== "object") {
    return 0;
  }
  const underrealm = state.underrealm;
  if (!underrealm || typeof underrealm !== "object") {
    return 0;
  }
  const layerDepth = Array.isArray(underrealm.layers)
    ? underrealm.layers.reduce(
      (max, layer) => Math.max(max, Math.floor(Number(layer && layer.depth || 0))),
      0,
    )
    : 0;
  const configuredDepth = Math.floor(Number(underrealm.maxDepth || 0));
  return Math.max(0, Math.max(layerDepth, configuredDepth));
}

// Function: normalizeUnlockedDepthFromState.
function normalizeUnlockedDepthFromState(state) {
  if (!state || typeof state !== "object") {
    return 0;
  }
  const underrealm = state.underrealm;
  if (!underrealm || typeof underrealm !== "object") {
    return 0;
  }
  const value = Math.floor(Number(underrealm.maxUnlockedDepth || 0));
  return Math.max(0, value);
}

// Function: resolveUnderrealmExportOverrides.
function resolveUnderrealmExportOverrides(currentConfig, parsedArgs, snapshot) {
  const underrealmConfig = (currentConfig && currentConfig.underrealm) || {};
  const configMaxDepth = Math.max(0, Math.floor(Number(underrealmConfig.max_depth || 0)));
  const snapshotMaxDepth = normalizeMaxDepthFromState(snapshot);
  const snapshotUnlockedDepth = normalizeUnlockedDepthFromState(snapshot);
  const availableMaxDepth = Math.max(configMaxDepth, snapshotMaxDepth);
  const argMaxDepth = normalizeDepthNumber(
    parsedArgs.underrealmMaxDepth ?? parsedArgs.maxUnderrealmDepth,
  );
  const argUnlockedDepth = normalizeDepthNumber(
    parsedArgs.underrealmUnlockedDepth ?? parsedArgs.unlockedDepth,
  );
  const maxDepth = Math.max(
    0,
    argMaxDepth !== null
      ? clampNumber(argMaxDepth, 0, availableMaxDepth)
      : availableMaxDepth,
  );
  const unlockedDepth = clampNumber(
    Math.max(
      0,
      argUnlockedDepth !== null ? argUnlockedDepth : snapshotUnlockedDepth,
    ),
    0,
    maxDepth,
  );
  return {
    enabled: maxDepth > 0,
    maxDepth,
    maxUnlockedDepth: unlockedDepth,
  };
}

// Function: parseLayerDepthToken.
function parseLayerDepthToken(token) {
  if (!token) {
    return null;
  }
  const normalized = String(token).trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized === "surface" || normalized === "s" || normalized === "0") {
    return 0;
  }
  let match = normalized.match(/^d(\d+)$/);
  if (match) {
    return Math.max(0, Math.floor(Number(match[1])));
  }
  match = normalized.match(/^depth(\d+)$/);
  if (match) {
    return Math.max(0, Math.floor(Number(match[1])));
  }
  if (/^\d+$/.test(normalized)) {
    return Math.max(0, Math.floor(Number(normalized)));
  }
  return null;
}

// Function: appendLayerDepth.
function appendLayerDepth(depths, depthSet, depth) {
  const normalized = Math.max(0, Math.floor(Number(depth || 0)));
  if (depthSet.has(normalized)) {
    return;
  }
  depthSet.add(normalized);
  depths.push(normalized);
}

// Function: expandDepthToken.
function expandDepthToken(depths, depthSet, token, underrealmOverrides) {
  const normalized = String(token || "").trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  const maxDepth = Math.max(0, Number(underrealmOverrides.maxDepth || 0));
  const maxUnlockedDepth = Math.max(
    0,
    Number(underrealmOverrides.maxUnlockedDepth || 0),
  );
  if (normalized === "all") {
    appendLayerDepth(depths, depthSet, 0);
    for (let depth = 1; depth <= maxDepth; depth += 1) {
      appendLayerDepth(depths, depthSet, depth);
    }
    return true;
  }
  if (normalized === "unlocked") {
    appendLayerDepth(depths, depthSet, 0);
    for (let depth = 1; depth <= maxUnlockedDepth; depth += 1) {
      appendLayerDepth(depths, depthSet, depth);
    }
    return true;
  }
  if (normalized === "underrealm" || normalized === "deep") {
    for (let depth = 1; depth <= maxUnlockedDepth; depth += 1) {
      appendLayerDepth(depths, depthSet, depth);
    }
    return true;
  }
  return false;
}

// Function: resolveLayerSpecs.
function resolveLayerSpecs(currentConfig, parsedArgs, snapshot, underrealmOverrides) {
  const source = parsedArgs.layers ?? parsedArgs.layer;
  if (source === undefined || source === null || String(source).trim() === "") {
    return [{ kind: "surface", depth: 0, label: "Surface" }];
  }

  const tokens = String(source)
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (tokens.length === 0) {
    return [{ kind: "surface", depth: 0, label: "Surface" }];
  }

  const depths = [];
  const depthSet = new Set();
  for (const token of tokens) {
    if (expandDepthToken(depths, depthSet, token, underrealmOverrides)) {
      continue;
    }
    const depth = parseLayerDepthToken(token);
    if (depth === null) {
      throw new Error(
        `Invalid layer token "${token}". Use surface,d1,d2 or unlocked/all.`,
      );
    }
    appendLayerDepth(depths, depthSet, depth);
  }

  if (depths.length === 0) {
    appendLayerDepth(depths, depthSet, 0);
  }

  const requestedDepth = depths.reduce((max, depth) => Math.max(max, depth), 0);
  const maxDepth = Math.max(0, Number(underrealmOverrides.maxDepth || 0));
  if (requestedDepth > 0 && maxDepth <= 0) {
    throw new Error("Underrealm layers requested, but underrealm is disabled in config.");
  }
  if (requestedDepth > maxDepth) {
    throw new Error(
      `Requested layer depth ${requestedDepth} exceeds max underrealm depth ${maxDepth}.`,
    );
  }
  underrealmOverrides.maxUnlockedDepth = Math.max(
    0,
    Math.max(Number(underrealmOverrides.maxUnlockedDepth || 0), requestedDepth),
  );

  return depths.map((depth) => {
    if (depth <= 0) {
      return { kind: "surface", depth: 0, label: "Surface" };
    }
    return {
      kind: "underrealm",
      depth,
      label: `Depth ${depth}`,
    };
  });
}

// Function: applyUnderrealmExportOverrides.
function applyUnderrealmExportOverrides(state, underrealmOverrides) {
  if (!state || !state.underrealm || underrealmOverrides.enabled !== true) {
    return;
  }
  const underrealm = state.underrealm;
  const availableDepth = Array.isArray(underrealm.layers)
    ? underrealm.layers.reduce(
      (max, layer) => Math.max(max, Math.floor(Number(layer && layer.depth || 0))),
      0,
    )
    : 0;
  const maxDepth = clampNumber(
    Number(underrealmOverrides.maxDepth || 0),
    0,
    Math.max(0, availableDepth),
  );
  underrealm.maxDepth = maxDepth;
  const unlockedDepth = clampNumber(
    Number(underrealmOverrides.maxUnlockedDepth || 0),
    0,
    maxDepth,
  );
  underrealm.maxUnlockedDepth = unlockedDepth;
  underrealm.activeDepth = clampNumber(
    Number(underrealm.activeDepth || 0),
    0,
    unlockedDepth,
  );
  if (underrealm.discovery && typeof underrealm.discovery === "object") {
    if (unlockedDepth > 0) {
      underrealm.discovery.found = true;
    }
  }
}

// Function: applyLayerSelection.
function applyLayerSelection(state, layerSpec) {
  if (!state || !state.underrealm) {
    return;
  }
  const depth = Math.max(0, Math.floor(Number(layerSpec && layerSpec.depth || 0)));
  if (depth <= 0) {
    state.underrealm.activeDepth = 0;
    return;
  }
  const maxDepth = Math.max(
    0,
    Math.floor(Number(state.underrealm.maxDepth || 0)),
  );
  const nextUnlockedDepth = clampNumber(
    depth,
    0,
    maxDepth,
  );
  state.underrealm.maxUnlockedDepth = Math.max(
    Math.floor(Number(state.underrealm.maxUnlockedDepth || 0)),
    nextUnlockedDepth,
  );
  state.underrealm.activeDepth = clampNumber(
    depth,
    0,
    Math.floor(Number(state.underrealm.maxUnlockedDepth || 0)),
  );
}

// Function: getRenderedTerrain.
function getRenderedTerrain(state, layerSpec) {
  const depth = Math.max(0, Math.floor(Number(layerSpec && layerSpec.depth || 0)));
  if (depth <= 0 || !state || !state.underrealm || !Array.isArray(state.underrealm.layers)) {
    return state ? state.terrain : null;
  }
  const layer = state.underrealm.layers.find(
    (entry) => Math.floor(Number(entry && entry.depth || 0)) === depth,
  );
  if (layer && layer.terrain) {
    return layer.terrain;
  }
  return state.terrain;
}

// Function: buildExportConfig.
function buildExportConfig(source, options) {
  const cloned = JSON.parse(JSON.stringify(source));
  cloned.display = cloned.display || {};
  cloned.display.autoSize = false;
  cloned.display.header = {
    ...(cloned.display.header || {}),
    enabled: false,
    height: 0,
  };
  cloned.display.footer = {
    ...(cloned.display.footer || {}),
    enabled: false,
    height: 0,
  };
  // Map only: no frame or key bar, no dashboard (the whole grid is land), no story ribbon or focus cues.
  cloned.display.frame = { ...(cloned.display.frame || {}), enabled: false };
  cloned.display.mapInset = { ...(cloned.display.mapInset || {}), enabled: false };
  // Still pictures: no weather particles or water shimmer (the night render passes a clock for the dark).
  if (cloned.display.weather_effects) cloned.display.weather_effects = { ...cloned.display.weather_effects, enabled: false };
  if (cloned.display.map_animations) cloned.display.map_animations = { ...cloned.display.map_animations, enabled: false };
  if (cloned.display.storyRibbon) cloned.display.storyRibbon = { ...cloned.display.storyRibbon, enabled: false };
  if (cloned.display.storyFocusOverlay) cloned.display.storyFocusOverlay = { ...cloned.display.storyFocusOverlay, enabled: false };
  cloned.display.colors = cloned.display.colors || {};
  cloned.display.colors.enabled = true;
  if (!cloned.display.colors.reset) {
    cloned.display.colors.reset = "\x1b[0m";
  }
  applyExportPalette(cloned);
  if (cloned.display.frame && cloned.display.frame.enabled) {
    cloned.display.width = options.width + 2;
    cloned.display.height = options.height + 2;
  } else {
    cloned.display.width = options.width;
    cloned.display.height = options.height;
  }
  if (options.seedOverride !== null && Number.isFinite(options.seedOverride)) {
    cloned.display.terrain = cloned.display.terrain || {};
    cloned.display.terrain.seed = Math.floor(options.seedOverride);
  }
  return cloned;
}

// A seeded colony played without a policy (the council decides), with Math.random pinned to the
// seed so the same arguments always draw the same poster.
function createPlayedColony(exportConfig, runtime, seed) {
  const nativeRandom = Math.random;
  Math.random = mulberry32(Number.isFinite(seed) ? seed : 1);
  try {
    const state = createInitialState(exportConfig, runtime);
    const ui = JSON.parse(JSON.stringify(state.ui || {}));
    return { state, ui, random: Math.random, population: 0, structures: 0 };
  } finally {
    Math.random = nativeRandom;
  }
}

// Advance a played colony to `target` ticks with its own pinned random stream.
function playColony(played, exportConfig, runtime, target) {
  const nativeRandom = Math.random;
  Math.random = played.random;
  try {
    while (played.state.tick < target) {
      stepState(played.state, exportConfig, runtime, null);
    }
  } finally {
    Math.random = nativeRandom;
  }
  played.population = Array.isArray(played.state.dwarves) ? played.state.dwarves.length : 0;
  played.structures = Array.isArray(played.state.structures) ? played.state.structures.length : 0;
}

// A render copy of a played colony: the map pieces are shared read-only, the entity lists are
// replaced on the copy, and the interface state is the fresh one (no panel, ribbon or transition).
function renderView(played) {
  const view = { ...played.state, ui: JSON.parse(JSON.stringify(played.ui)) };
  if (view.temple && typeof view.temple === "object") view.temple = { ...view.temple };
  if (view.underrealm && typeof view.underrealm === "object") view.underrealm = { ...view.underrealm };
  return view;
}

// The first tick at or after `from` at the end of a spring or a summer (the seasons shown by default).
function nextSettledTick(currentConfig, from, seasonProgress) {
  const order = (currentConfig.seasons && Array.isArray(currentConfig.seasons.order) ? currentConfig.seasons.order : [])
    .map((name) => String(name).toLowerCase());
  const shown = ["spring", "summer"].filter((name) => order.length === 0 || order.includes(name));
  return Math.min(...shown.map((name) => nextSeasonTick(
    currentConfig,
    resolveSeasonTick(currentConfig, name, seasonProgress).tick,
    from,
  )));
}

// The first tick at or after `from` that sits at the same point of the year as `seasonTick`.
function nextSeasonTick(currentConfig, seasonTick, from) {
  const seasons = currentConfig.seasons || {};
  const count = Array.isArray(seasons.order) && seasons.order.length > 0 ? seasons.order.length : 4;
  const year = Math.max(1, Number(seasons.durationTicks || 200)) * count;
  const offset = ((seasonTick % year) + year) % year;
  const base = Math.floor(from / year) * year + offset;
  return base >= from ? base : base + year;
}

// Small seeded PRNG (same as the fingerprint's) for played exports.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Function: resolveSeasonTick.
function resolveSeasonTick(currentConfig, seasonName, seasonProgress) {
  const seasons = currentConfig.seasons || {};
  const order =
    Array.isArray(seasons.order) && seasons.order.length > 0
      ? seasons.order.map((name) => String(name).toLowerCase())
      : ["spring", "summer", "autumn", "winter"];
  const picked = seasonName ? String(seasonName).toLowerCase() : order[0];
  const index = order.indexOf(picked);
  if (index === -1) {
    throw new Error(
      `Unknown season "${seasonName}". Available: ${order.join(", ")}`,
    );
  }
  const duration = Math.max(1, Number(seasons.durationTicks || 200));
  const progress = clampNumber(
    Number.isFinite(seasonProgress) ? seasonProgress : 0.5,
    0,
    1,
  );
  const tickInSeason = clampNumber(
    Math.round(duration * progress),
    1,
    duration,
  );
  const tick = index * duration + tickInSeason;
  return { name: picked, index, duration, tick, progress, tickInSeason };
}

// Function: resolveSeasonList.
function resolveSeasonList(currentConfig, seasonName, allSeasons) {
  const seasons = currentConfig.seasons || {};
  const order =
    Array.isArray(seasons.order) && seasons.order.length > 0
      ? seasons.order.map((name) => String(name).toLowerCase())
      : ["spring", "summer", "autumn", "winter"];
  if (allSeasons) {
    return order;
  }
  if (!seasonName) {
    return [order[0]];
  }
  const picked = String(seasonName).toLowerCase();
  if (!order.includes(picked)) {
    throw new Error(`Unknown season "${seasonName}". Available: ${order.join(", ")}`);
  }
  return [picked];
}

// Function: loadExportSnapshot.
function loadExportSnapshot(value) {
  if (!value) {
    return null;
  }
  const filePath = path.resolve(String(value));
  let raw = null;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new Error(`Failed to read export snapshot: ${err.message}`);
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid export snapshot JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Export snapshot must be a JSON object.");
  }
  return parsed;
}

// Function: applyExportSnapshot.
function applyExportSnapshot(state, snapshot, symbols) {
  if (!snapshot || typeof snapshot !== "object") {
    return;
  }
  if (Array.isArray(snapshot.structures)) {
    const normalized = snapshot.structures
      .map((structure) => normalizeSnapshotStructure(structure, symbols))
      .filter((value) => value !== null);
    state.structures = normalized;
  }
  if (snapshot.roads && snapshot.roads.types) {
    const normalized = normalizeSnapshotRoads(snapshot.roads);
    if (normalized) {
      state.roads = normalized;
    }
  }
  if (snapshot.temple && typeof snapshot.temple === "object") {
    const normalizedTemple = normalizeSnapshotTemple(snapshot.temple, state);
    if (normalizedTemple) {
      state.temple = normalizedTemple;
    }
  }
}

// Function: normalizeSnapshotStructure.
function normalizeSnapshotStructure(structure, symbols) {
  if (!structure || typeof structure !== "object") {
    return null;
  }
  const type = String(structure.type || "");
  if (!type) {
    return null;
  }
  const x = Number(structure.x);
  const y = Number(structure.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  const symbol = resolveSnapshotSymbol(structure, symbols, type);
  return {
    id: structure.id,
    type,
    x: Math.floor(x),
    y: Math.floor(y),
    symbol,
    level: structure.level,
    capacity: structure.capacity,
  };
}

// Function: resolveSnapshotSymbol.
function resolveSnapshotSymbol(structure, symbols, type) {
  if (structure && typeof structure.symbol === "string" && structure.symbol) {
    return structure.symbol;
  }
  if (symbols && typeof symbols === "object") {
    if (symbols[type]) {
      return symbols[type];
    }
    if (type === "house" && symbols.house) {
      return symbols.house;
    }
  }
  return "?";
}

// Function: normalizeSnapshotRoads.
function normalizeSnapshotRoads(roads) {
  if (!roads || typeof roads !== "object" || !Array.isArray(roads.types)) {
    return null;
  }
  const types = roads.types.map((row) => (Array.isArray(row) ? row.slice() : []));
  const inferredHeight = types.length;
  const inferredWidth = types.reduce((max, row) => Math.max(max, row.length), 0);
  const width = Number.isFinite(Number(roads.width))
    ? Math.floor(Number(roads.width))
    : inferredWidth;
  const height = Number.isFinite(Number(roads.height))
    ? Math.floor(Number(roads.height))
    : inferredHeight;
  return { width, height, types };
}

// Function: normalizeSnapshotTemple.
function normalizeSnapshotTemple(temple, state) {
  if (!temple || typeof temple !== "object") {
    return null;
  }
  const width = Number(state && state.terrain && state.terrain.width || 0);
  const height = Number(state && state.terrain && state.terrain.height || 0);
  const stage = Math.max(0, Math.floor(Number(temple.stage || 0)));
  const maxStage = Math.max(stage, Math.floor(Number(temple.maxStage || stage)));
  let site = null;
  if (
    temple.site
    && Number.isFinite(Number(temple.site.x))
    && Number.isFinite(Number(temple.site.y))
  ) {
    let x = Math.floor(Number(temple.site.x));
    let y = Math.floor(Number(temple.site.y));
    if (width > 0) {
      x = Math.max(0, Math.min(width - 1, x));
    }
    if (height > 0) {
      y = Math.max(0, Math.min(height - 1, y));
    }
    site = {
      x,
      y,
      terrainType: temple.site.terrainType || null,
    };
  }
  return {
    enabled: temple.enabled !== false,
    stage,
    maxStage,
    site,
    blockedReason: null,
    lastBuildTick: null,
    completedAtTick: Number.isFinite(Number(temple.completedAtTick))
      ? Number(temple.completedAtTick)
      : null,
    history: [],
  };
}

// Function: stripNonMapEntities.
function stripNonMapEntities(state, options = {}) {
  const includeStructures = options.includeStructures === true;
  state.nodes = [];
  if (!includeStructures && state.temple && typeof state.temple === "object") {
    state.temple.stage = 0;
    state.temple.site = null;
  }
  if (!includeStructures) {
    const keepStructures = new Set(["mine", "ruins"]);
    state.structures = Array.isArray(state.structures)
      ? state.structures.filter((structure) => keepStructures.has(structure.type))
      : [];
  } else if (!Array.isArray(state.structures)) {
    state.structures = [];
  }
  state.dwarves = [];
  state.wildlife = null;
  state.raid = null;
  state.merchant = null;
}

// Function: normalizeFrameLines.
function normalizeFrameLines(frame, height) {
  const trimmed = frame.replace(/\n$/, "");
  const lines = trimmed.length > 0 ? trimmed.split("\n") : [];
  while (lines.length < height) {
    lines.push("");
  }
  if (lines.length > height) {
    return lines.slice(0, height);
  }
  return lines;
}

// Function: parseAnsiLines.
function parseAnsiLines(lines, options) {
  const rows = [];
  const defaultColor = options.defaultColor;
  for (const line of lines) {
    const row = [];
    let style = { color: defaultColor, background: null };
    let index = 0;
    while (index < line.length) {
      const codePoint = line.codePointAt(index);
      const char = String.fromCodePoint(codePoint);
      if (char === "\x1b" && line[index + 1] === "[") {
        const end = line.indexOf("m", index + 2);
        if (end !== -1) {
          const sequence = line.slice(index + 2, end);
          style = applySgr(sequence, style, defaultColor);
          index = end + 1;
          continue;
        }
      }
      row.push({ char, color: style.color, background: style.background });
      index += char.length;
    }
    while (row.length < options.width) {
      row.push({ char: " ", color: defaultColor, background: null });
    }
    if (row.length > options.width) {
      rows.push(row.slice(0, options.width));
    } else {
      rows.push(row);
    }
  }
  return rows;
}

// Function: applySgr. Foreground and background colours of one SGR sequence ({ color, background }).
function applySgr(sequence, current, defaultColor) {
  if (!sequence) {
    return { color: defaultColor, background: null };
  }
  const codes = sequence
    .split(";")
    .map((value) => Number(value))
    .filter(Number.isFinite);
  if (codes.length === 0) {
    return { color: defaultColor, background: null };
  }
  let color = current.color;
  let background = current.background;
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 0) {
      color = defaultColor;
      background = null;
      continue;
    }
    if (code === 39) {
      color = defaultColor;
      continue;
    }
    if (code === 49) {
      background = null;
      continue;
    }
    if ((code === 38 || code === 48) && i + 1 < codes.length) {
      const mode = codes[i + 1];
      let picked = null;
      if (mode === 2 && i + 4 < codes.length) {
        picked = rgbColor(codes[i + 2], codes[i + 3], codes[i + 4]);
        i += 4;
      } else if (mode === 5 && i + 2 < codes.length) {
        picked = xtermColor(codes[i + 2]);
        i += 2;
      }
      if (picked) {
        if (code === 38) color = picked;
        else background = picked;
      }
      continue;
    }
    if (code >= 30 && code <= 37) {
      color = xtermColor(code - 30);
      continue;
    }
    if (code >= 90 && code <= 97) {
      color = xtermColor(code - 90 + 8);
      continue;
    }
    if (code >= 40 && code <= 47) {
      background = xtermColor(code - 40);
      continue;
    }
    if (code >= 100 && code <= 107) {
      background = xtermColor(code - 100 + 8);
    }
  }
  return { color, background };
}

// Function: rgbColor.
function rgbColor(r, g, b) {
  const clamped = (value) => Math.max(0, Math.min(255, Number(value || 0)));
  const red = clamped(r);
  const green = clamped(g);
  const blue = clamped(b);
  return { r: red, g: green, b: blue, css: `rgb(${red}, ${green}, ${blue})` };
}

// Function: xtermColor.
function xtermColor(code) {
  if (code < 0) {
    return rgbColor(255, 255, 255);
  }
  if (code < 16) {
    const entry = EXPORT_ANSI_16_PALETTE[code] || EXPORT_ANSI_16_PALETTE[7];
    return rgbColor(entry[0], entry[1], entry[2]);
  }
  if (code >= 16 && code <= 231) {
    const index = code - 16;
    const r = Math.floor(index / 36);
    const g = Math.floor((index % 36) / 6);
    const b = index % 6;
    const steps = [0, 95, 135, 175, 215, 255];
    return rgbColor(steps[r], steps[g], steps[b]);
  }
  if (code >= 232 && code <= 255) {
    const level = 8 + (code - 232) * 10;
    return rgbColor(level, level, level);
  }
  return rgbColor(255, 255, 255);
}

// Function: renderToPng.
async function renderToPng(rows, options) {
  const html = buildHtml(rows, options);
  const browser = await puppeteer.launch({
    headless: "new",
    args: ["--disable-gpu", "--disable-dev-shm-usage"],
  });
  let page;
  try {
    page = await browser.newPage();
    await page.setViewport({
      width: 800,
      height: 600,
      deviceScaleFactor: options.scale,
    });
    await page.setContent(html, { waitUntil: "load" });
    const size = await page.evaluate(() => {
      const map = document.getElementById("map");
      if (!map) {
        return null;
      }
      const rect = map.getBoundingClientRect();
      return {
        width: Math.max(1, Math.ceil(rect.width)),
        height: Math.max(1, Math.ceil(rect.height)),
      };
    });
    if (!size) {
      throw new Error("Failed to measure map size for export.");
    }
    if (options.resolution) {
      return await screenshotAtResolution(page, size, options);
    }
    await page.setViewport({
      width: size.width,
      height: size.height,
      deviceScaleFactor: options.scale,
    });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const metrics = await page.evaluate((columns, rows) => {
      const map = document.getElementById("map");
      if (!map) {
        return null;
      }
      const rect = map.getBoundingClientRect();
      return {
        width: Math.max(1, Math.ceil(rect.width)),
        height: Math.max(1, Math.ceil(rect.height)),
        cellWidth: rect.width / Math.max(1, columns),
        cellHeight: rect.height / Math.max(1, rows),
      };
    }, options.columns, options.rows);
    if (!metrics) {
      throw new Error("Failed to measure map metrics for export.");
    }
    const mapHandle = await page.$("#map");
    if (!mapHandle) {
      throw new Error("Failed to locate map element for export.");
    }
    // Puppeteer 26 returns a Uint8Array; the PNG chunk writer needs a Buffer.
    const buffer = Buffer.from(await mapHandle.screenshot({ type: "png" }));
    return { buffer, metrics };
  } finally {
    if (browser) {
      await browser.close();
    }
  }
}

// Exact-size PNG: the map scaled to fit the resolution, centred on the background (any spare space is
// under one cell when the cells were fitted to the resolution).
async function screenshotAtResolution(page, size, options) {
  const target = options.resolution;
  const scale = Math.min(target.width / size.width, target.height / size.height);
  const canvasWidth = target.width / scale;
  const canvasHeight = target.height / scale;
  await page.setViewport({
    width: Math.ceil(canvasWidth),
    height: Math.ceil(canvasHeight),
    deviceScaleFactor: scale,
  });
  await page.evaluate((left, top) => {
    const map = document.getElementById("map");
    map.style.left = `${left}px`;
    map.style.top = `${top}px`;
  }, (canvasWidth - size.width) / 2, (canvasHeight - size.height) / 2);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const metrics = await page.evaluate((columns, rows) => {
    const rect = document.getElementById("map").getBoundingClientRect();
    return {
      width: Math.max(1, Math.ceil(rect.width)),
      height: Math.max(1, Math.ceil(rect.height)),
      cellWidth: rect.width / Math.max(1, columns),
      cellHeight: rect.height / Math.max(1, rows),
    };
  }, options.columns, options.rows);
  // The capture rounds fractional device pixels either way: take one pixel more, then cut the image to the
  // exact size on a plain canvas.
  const captured = await page.screenshot({
    type: "png",
    clip: { x: 0, y: 0, width: canvasWidth + 1 / scale, height: canvasHeight + 1 / scale },
  });
  const cropPage = await page.browser().newPage();
  await cropPage.setViewport({ width: 64, height: 64, deviceScaleFactor: 1 });
  const dataUrl = await cropPage.evaluate(async (source, width, height) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/png");
  }, `data:image/png;base64,${Buffer.from(captured).toString("base64")}`, target.width, target.height);
  await cropPage.close();
  const buffer = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const canvas = {
    width: canvasWidth,
    height: canvasHeight,
    left: (canvasWidth - size.width) / 2,
    top: (canvasHeight - size.height) / 2,
  };
  return { buffer, metrics, scale, canvas };
}

// The requested output size in pixels: --resolution=WxH, or --paper (landscape unless --portrait) at
// --dpi (default 300); null when neither is given.
function resolveResolution(options) {
  if (options.resolution !== undefined) {
    const match = String(options.resolution).trim().toLowerCase().match(/^(\d+)\s*[x*]\s*(\d+)$/);
    if (!match || Number(match[1]) < 64 || Number(match[2]) < 64) {
      throw new Error(`Invalid resolution "${options.resolution}": use WIDTHxHEIGHT in pixels, e.g. 3840x2160.`);
    }
    return { width: Number(match[1]), height: Number(match[2]) };
  }
  if (options.paper === undefined) {
    return null;
  }
  const paper = PAPER_MM[String(options.paper).toLowerCase()];
  if (!paper) {
    throw new Error(`Unknown paper "${options.paper}". Available: ${Object.keys(PAPER_MM).join(", ")}`);
  }
  const dpi = Math.max(36, Number(options.dpi || 300));
  const [shortSide, longSide] = paper.map((mm) => Math.round((mm / 25.4) * dpi));
  return options.portrait === true
    ? { width: shortSide, height: longSide }
    : { width: longSide, height: shortSide };
}

// Map cells that fill a resolution at a render scale: one cell's size measured with the export font.
async function fitCellsToResolution(resolution, options) {
  const sampleColumns = 100;
  const sampleRows = 20;
  const sampleRow = Array.from({ length: sampleColumns }, () => ({ char: "n", color: null }));
  const rows = Array.from({ length: sampleRows }, () => sampleRow);
  const foreground = { r: 255, g: 255, b: 255, css: "rgb(255, 255, 255)" };
  const background = { r: 0, g: 0, b: 0, css: "rgb(0, 0, 0)" };
  const html = buildHtml(rows, { ...options, foreground, background });
  const browser = await puppeteer.launch({ headless: "new", args: ["--disable-gpu", "--disable-dev-shm-usage"] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "load" });
    const rect = await page.evaluate(() => {
      const box = document.getElementById("map").getBoundingClientRect();
      return { width: box.width, height: box.height };
    });
    const cellWidth = rect.width / sampleColumns;
    const cellHeight = rect.height / sampleRows;
    let scale;
    if (Number.isFinite(options.fontPx) && options.fontPx > 0) {
      scale = options.fontPx / cellHeight;
    } else if (Number.isFinite(options.scale) && options.scale > 0) {
      scale = options.scale;
    } else {
      const rows = Math.max(12, Number.isFinite(options.rows) ? options.rows : EXPORT_DEFAULT_ROWS);
      scale = resolution.height / rows / cellHeight;
    }
    return {
      columns: Math.max(24, Math.floor(resolution.width / scale / cellWidth)),
      rows: Math.max(12, Math.floor(resolution.height / scale / cellHeight)),
    };
  } finally {
    await browser.close();
  }
}

// Function: renderToSvg.
function renderToSvg(rows, options) {
  const metrics = options.metrics || {};
  const fallbackCellWidth = Number(options.baseFontSize || 14) * 0.6;
  const fallbackCellHeight =
    Number(options.baseFontSize || 14) * Number(options.lineHeightRatio || 1.2);
  const cellWidth = Number.isFinite(metrics.cellWidth)
    ? metrics.cellWidth
    : fallbackCellWidth;
  const cellHeight = Number.isFinite(metrics.cellHeight)
    ? metrics.cellHeight
    : fallbackCellHeight;
  const width = Number.isFinite(metrics.width)
    ? metrics.width
    : cellWidth * Math.max(1, Number(options.columns || 0));
  const height = Number.isFinite(metrics.height)
    ? metrics.height
    : cellHeight * Math.max(1, Number(options.rows || 0));
  return buildSvg(rows, {
    width,
    height,
    cellWidth,
    cellHeight,
    baseFontSize: options.baseFontSize,
    fontFamily: options.fontFamily,
    background: options.background,
    foreground: options.foreground,
    metadata: options.metadata,
    pixelScale: options.pixelScale,
    canvas: options.canvas,
  });
}

// Function: buildSvg.
function buildSvg(rows, options) {
  const widthValue = Number(options.width || 0);
  const heightValue = Number(options.height || 0);
  const fontSize = Number(options.baseFontSize || 14);
  const cellWidth = Number(options.cellWidth || 0);
  const fallbackCellWidth = fontSize * 0.6;
  const safeCellWidth = Number.isFinite(cellWidth) && cellWidth > 0
    ? cellWidth
    : fallbackCellWidth;
  // With an exact resolution the SVG frames the same canvas as the PNG (the map centred, no padding);
  // otherwise half a cell of padding. Either way it opens at the PNG's pixel size (viewBox in CSS units).
  const canvas = options.canvas || null;
  const pad = canvas ? 0 : Math.max(0, Math.ceil(safeCellWidth * 0.5));
  const offsetX = canvas ? canvas.left : pad;
  const offsetY = canvas ? canvas.top : pad;
  const viewWidth = canvas ? canvas.width : widthValue + pad * 2;
  const viewHeight = canvas ? canvas.height : heightValue + pad * 2;
  const pixelScale = Math.max(1e-6, Number(options.pixelScale || 1));
  const width = formatSvgNumber(viewWidth);
  const height = formatSvgNumber(viewHeight);
  const pixelWidth = Math.round(viewWidth * pixelScale);
  const pixelHeight = Math.round(viewHeight * pixelScale);
  const background = options.background
    ? options.background.css
    : "rgb(0, 0, 0)";
  const foreground = options.foreground
    ? options.foreground.css
    : "rgb(255, 255, 255)";
  const fontFamily = String(options.fontFamily || "monospace");
  const cellHeight = Number(options.cellHeight || fontSize);
  const style = escapeXml(
    `font-family: ${fontFamily}; font-size: ${fontSize}px; font-variant-ligatures: none; font-feature-settings: 'liga' 0; letter-spacing: 0;`,
  );
  const metadata = options.metadata
    ? `<metadata id="NodeDwarves">${escapeXml(JSON.stringify(options.metadata))}</metadata>`
    : "";
  const fills = [];
  rows.forEach((row, index) => {
    let start = 0;
    for (let col = 1; col <= row.length; col += 1) {
      const runFill = row[start] && row[start].background ? row[start].background.css : null;
      const nextFill = col < row.length && row[col] && row[col].background ? row[col].background.css : null;
      if (col < row.length && nextFill === runFill) continue;
      if (runFill) {
        fills.push(`<rect x="${formatSvgNumber(offsetX + safeCellWidth * start)}" y="${formatSvgNumber(offsetY + cellHeight * index)}" width="${formatSvgNumber(safeCellWidth * (col - start))}" height="${formatSvgNumber(cellHeight)}" fill="${escapeXml(runFill)}" />`);
      }
      start = col;
    }
  });
  const lines = rows.map((row, index) => {
    const y = formatSvgNumber(offsetY + cellHeight * (index + 1));
    const content = buildSvgLine(row, foreground);
    return `<text x="${formatSvgNumber(offsetX)}" y="${y}" xml:space="preserve" dominant-baseline="text-after-edge">${content}</text>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${pixelWidth}" height="${pixelHeight}" viewBox="0 0 ${width} ${height}" overflow="visible">\n  <rect width="100%" height="100%" fill="${escapeXml(background)}" />\n  ${metadata}\n  ${fills.length ? `<g id="cells" shape-rendering="crispEdges">${fills.join("")}</g>` : ""}\n  <g id="map" style="${style}">\n    ${lines.join("\n    ")}\n  </g>\n</svg>\n`;
}

// Function: buildSvgLine.
function buildSvgLine(row, defaultColor) {
  if (!row || row.length === 0) {
    return "";
  }
  let output = "";
  let buffer = "";
  let current = null;
  const flush = () => {
    if (!buffer) {
      return;
    }
    const color = current && current.css ? current.css : defaultColor;
    output += `<tspan fill="${escapeXml(color)}">${escapeXml(buffer)}</tspan>`;
    buffer = "";
  };
  for (const cell of row) {
    const next = cell && cell.color ? cell.color : null;
    const char = cell ? cell.char : " ";
    if (current && next && current.css === next.css) {
      buffer += char;
      continue;
    }
    flush();
    current = next;
    buffer += char;
  }
  flush();
  return output;
}

// Function: buildHtml.
function buildHtml(rows, options) {
  // Cell backgrounds (the night map) need whole-height lines: each line is a block of one line height and
  // its runs inline blocks, so backgrounds meet without gaps. Maps without backgrounds keep plain lines.
  const blocks = rows.some((row) => row.some((cell) => cell && cell.background));
  const htmlLines = rows.map((row) => buildHtmlLine(row, options.foreground.css));
  const lines = blocks ? htmlLines.map((line) => `<div class="l">${line}</div>`) : htmlLines;
  const style = `
    html, body {
      margin: 0;
      padding: 0;
      background: ${options.background.css};
    }
    #viewport {
      position: relative;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      background: ${options.background.css};
    }
    #map {
      margin: 0;
      padding: 0;
      position: absolute;
      top: 0;
      left: 0;
      display: block;
      white-space: pre;
      font-family: ${options.fontFamily};
      font-size: ${options.baseFontSize}px;
      line-height: ${options.lineHeightRatio};
      color: ${options.foreground.css};
      background: ${options.background.css};
      font-variant-ligatures: none;
      font-feature-settings: \"liga\" 0;
      letter-spacing: 0;
    }
    #map .l {
      display: block;
      height: ${options.lineHeightRatio}em;
      white-space: pre;
    }
    #map .l span {
      display: inline-block;
      height: 100%;
      vertical-align: top;
    }
  `;
  return `<!doctype html>
<html>
  <head>
    <meta charset=\"utf-8\" />
    <style>${style}</style>
  </head>
  <body>
    <div id=\"viewport\">
      <pre id=\"map\">${lines.join(blocks ? "" : "\n")}</pre>
    </div>
  </body>
</html>`;
}

// Function: buildHtmlLine.
function buildHtmlLine(row, defaultColor) {
  if (!row || row.length === 0) {
    return "";
  }
  let output = "";
  let buffer = "";
  let current = null;
  let currentBackground = null;
  const flush = () => {
    if (!buffer) {
      return;
    }
    const color = current ? current.css : defaultColor;
    const fill = currentBackground ? `; background-color: ${currentBackground.css}` : "";
    output += `<span style=\"color: ${color}${fill}\">${buffer}</span>`;
    buffer = "";
  };
  for (const cell of row) {
    const next = cell && cell.color ? cell.color : null;
    const nextBackground = cell && cell.background ? cell.background : null;
    const char = cell ? cell.char : " ";
    const sameBackground = (currentBackground && currentBackground.css) === (nextBackground && nextBackground.css);
    if (current && next && current.css === next.css && sameBackground) {
      buffer += escapeHtml(char);
      continue;
    }
    flush();
    current = next;
    currentBackground = nextBackground;
    buffer += escapeHtml(char);
  }
  flush();
  return output;
}

// Function: escapeXml.
function escapeXml(value) {
  const raw = String(value);
  if (raw === "&") return "&amp;";
  if (raw === "<") return "&lt;";
  if (raw === ">") return "&gt;";
  if (raw === '"') return "&quot;";
  if (raw === "'") return "&apos;";
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Function: formatSvgNumber.
function formatSvgNumber(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "0";
  }
  return numeric.toFixed(3).replace(/\.?0+$/, "");
}

// Function: escapeHtml.
function escapeHtml(value) {
  if (value === "&") return "&amp;";
  if (value === "<") return "&lt;";
  if (value === ">") return "&gt;";
  if (value === '"') return "&quot;";
  return value;
}

// Function: summarizeTerrain.
function summarizeTerrain(terrain) {
  if (!terrain || !terrain.types) {
    return { counts: {}, hash: "0" };
  }
  const counts = {};
  let hash = 0x811c9dc5;
  for (let y = 0; y < terrain.types.length; y += 1) {
    const row = terrain.types[y] || [];
    for (let x = 0; x < row.length; x += 1) {
      const type = String(row[x] || "");
      counts[type] = (counts[type] || 0) + 1;
      for (let i = 0; i < type.length; i += 1) {
        hash ^= type.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      hash ^= x & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= y & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  if (Number.isFinite(terrain.seed)) {
    hash ^= terrain.seed & 0xffffffff;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return { counts, hash: hash.toString(16).padStart(8, "0") };
}

// Function: buildMetadata.
function buildMetadata(options) {
  const season = options.season || {};
  const terrain = options.terrain || {};
  const layer = options.layer || null;
  const layerDepth = Math.max(0, Math.floor(Number(layer && layer.depth || 0)));
  const layerTag = layerDepth <= 0 ? "surface" : `d${layerDepth}`;
  const configHash = hashObject({
    display: options.config.display,
    symbols: options.config.symbols,
    seasons: options.config.seasons,
  });
  const summary = options.terrainSummary || { counts: {}, hash: "0" };
  const metadata = {
    generator: "NodeDwarves map export",
    version: String(packageInfo.version || options.config.version || ""),
    generatedAt: new Date().toISOString(),
    map: {
      width: options.width,
      height: options.height,
    },
    tick: Number.isFinite(options.tick) ? options.tick : null,
    season: {
      name: season.name || null,
      index: Number.isFinite(season.index) ? season.index : null,
      globalIndex: Number.isFinite(season.globalIndex)
        ? season.globalIndex
        : null,
      tickInSeason: Number.isFinite(season.tickInSeason)
        ? season.tickInSeason
        : null,
      duration: Number.isFinite(season.duration) ? season.duration : null,
    },
    terrain: {
      seed: Number.isFinite(terrain.seed) ? terrain.seed : null,
      mode:
        options.config.display && options.config.display.terrain ? "valley" : null,
      width: Number.isFinite(terrain.width) ? terrain.width : null,
      height: Number.isFinite(terrain.height) ? terrain.height : null,
    },
    layer: {
      kind: layer && layer.kind ? String(layer.kind) : (layerDepth > 0 ? "underrealm" : "surface"),
      depth: layerDepth,
      tag: layerTag,
      label: layer && layer.label ? String(layer.label) : (layerDepth > 0 ? `Depth ${layerDepth}` : "Surface"),
    },
    terrainCounts: summary.counts,
    hashes: {
      terrain: summary.hash,
      config: configHash,
    },
    render: options.render || null,
  };
  metadata.signature = hashObject({
    map: metadata.map,
    tick: metadata.tick,
    season: metadata.season,
    terrain: metadata.terrain,
    layer: metadata.layer,
    terrainCounts: metadata.terrainCounts,
    hashes: metadata.hashes,
    render: metadata.render,
  });
  return metadata;
}

// Function: hashObject.
function hashObject(value) {
  const json = JSON.stringify(value);
  return crypto.createHash("sha256").update(json).digest("hex");
}

// Function: writeOutput.
function writeOutput(buffer, outDir, name, options) {
  const resolvedDir = path.isAbsolute(outDir)
    ? outDir
    : path.join(process.cwd(), outDir);
  const format = String(options.format || "png").toLowerCase();
  const outputDir = path.join(resolvedDir, format);
  fs.mkdirSync(outputDir, { recursive: true });
  const filenameBase = name
    ? sanitizeFilename(stripKnownExtension(String(name)))
    : buildFilenameBase(
        options.width,
        options.height,
        options.season,
        options.seed,
        options.layerTag,
        options.resolution,
        options.timeOfDay,
      );
  const outputPath = path.join(outputDir, `${filenameBase}.${format}`);
  fs.writeFileSync(outputPath, buffer);
  return outputPath;
}

// Function: buildFilenameBase.
function buildFilenameBase(width, height, season, seed, layerTag, resolution, timeOfDay) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const layerPart = layerTag ? `_${sanitizeFilename(String(layerTag))}` : "";
  const sizePart = resolution ? `${resolution.width}x${resolution.height}px_` : "";
  const timePart = timeOfDay === "night" ? "_night" : "";
  return `map_${sizePart}${width}x${height}_${season}_${seed}${layerPart}${timePart}_${stamp}`;
}

// Function: sanitizeFilename.
function sanitizeFilename(value) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

// Function: stripKnownExtension.
function stripKnownExtension(value) {
  const ext = path.extname(value).toLowerCase();
  if (ext === ".png" || ext === ".svg") {
    return value.slice(0, -ext.length);
  }
  return value;
}

// Function: insertTextChunk.
function insertTextChunk(pngBuffer, keyword, text) {
  const signature = pngBuffer.slice(0, 8);
  const chunks = [];
  let offset = 8;
  while (offset < pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.slice(offset + 4, offset + 8).toString("ascii");
    const end = offset + 12 + length;
    chunks.push({ type, start: offset, end });
    offset = end;
  }
  const insertAfter = chunks.find((chunk) => chunk.type === "IHDR");
  if (!insertAfter) {
    return pngBuffer;
  }
  const data = Buffer.from(`${keyword}\0${text}`, "utf8");
  const chunk = buildChunk("tEXt", data);
  const before = pngBuffer.slice(0, insertAfter.end);
  const after = pngBuffer.slice(insertAfter.end);
  return Buffer.concat([signature, before.slice(8), chunk, after]);
}

// Function: buildCrcTable.
function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

// Function: buildChunk.
function buildChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  const crcValue = crc32(Buffer.concat([typeBuffer, data]));
  crc.writeUInt32BE(crcValue >>> 0, 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

// Function: crc32.
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
