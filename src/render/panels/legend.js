"use strict";

const { padRight } = require("../../utils");
const { resolveUnderrealmView, underrealmViewGlyph } = require("../map/underrealm_view");
const { maybeT, slugKey } = require("../../i18n");
const { getColorConfig, colorizeLegend, applyColor } = require("../colors");
const { wrapLine, fitLine } = require("../format");
const { ruinsLegendEntries } = require("../map/ruins");
const { trailsLegendEntries } = require("../map/trails");
const { cartographySettings, cartographyGlyphs } = require("../map/cartography");
const { seaSettingsOf, terrainGlyph } = require("../../state/sea");

// Legend labels of the weather particles by weather type (display.weather_effects.types).
const WEATHER_LABELS = { rain: 'rain', storm: 'storm', drought: 'drought', cold: 'snow' };

function toPascalCase(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  return text
    .split(/[_\s-]+/)
    .filter((part) => part.length > 0)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join("");
}

function getResourceLabel(resourceConfig, resourceId) {
  const labels =
    resourceConfig && resourceConfig.labels ? resourceConfig.labels : null;
  const label = labels && labels[resourceId] ? labels[resourceId] : resourceId;
  return toPascalCase(label);
}

function pickSymbol(value, fallback) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  return fallback;
}

// Build raw legend and terrain entries for reuse.
function buildLegendSections(config, options = {}) {
  const useColor = options.color !== false;
  const detailed = options.detailed === true;
  const underrealmActive = options.underrealmActive === true;
  const symbols = config.symbols || {};
  const colors = getColorConfig(config);
  const resourceConfig = config.resources || {};
  const nodeConfig = resourceConfig.nodes || {};
  const structureConfig = config.structures || {};
  const terrainConfig = (config.display && config.display.terrain) || {};
  const terrainSymbols = terrainConfig.symbols || {};
  const underrealmTerrainConfig =
    (config.underrealm && config.underrealm.terrain) || {};
  const underrealmSymbols = underrealmTerrainConfig.symbols || {};
  const terrainEnabled =
    terrainConfig.enabled !== false &&
    terrainSymbols &&
    typeof terrainSymbols === "object";

  const formatEntry = (symbol, label, key) => {
    // A translated label (legend.entries.<label>) is shown as written; English keeps its PascalCase form.
    const translated = maybeT(config, `legend.entries.${slugKey(label)}`);
    const text = `${symbol} ${translated !== undefined ? translated : toPascalCase(label)}`;
    if (detailed) {
      return { text, colorKey: key || null };
    }
    return useColor ? colorizeLegend(text, key, colors) : text;
  };

  const legendParts = [];
  // Game v2 living map (V14): the glyphs of the v2 economy.
  if (underrealmActive) {
    const delverColorKey =
      colors.map && colors.map.underrealm_delver
        ? "underrealm_delver"
        : "dwarf";
    legendParts.push(
      formatEntry(symbols.dwarf || "☺", "delver crew", delverColorKey),
    );
    const hostilesConfig =
      (config.underrealm && config.underrealm.hostiles) || {};
    if (hostilesConfig.enabled !== false) {
      const hostileColorKey =
        colors.map && colors.map.underrealm_hostile
          ? "underrealm_hostile"
          : "beast";
      legendParts.push(
        formatEntry(
          symbols.underrealm_hostile || "☻",
          "deep hostiles",
          hostileColorKey,
        ),
      );
    }
  } else {
    legendParts.push(formatEntry(symbols.dwarf || "@", "dwarf", "dwarf"));
  }
  for (const resource of Object.keys(nodeConfig)) {
    if (isTerrainMappedResource(resourceConfig, terrainSymbols, resource)) {
      continue;
    }
    const symbol = symbols[resource] || resource[0] || "?";
    legendParts.push(
      formatEntry(symbol, getResourceLabel(resourceConfig, resource), resource),
    );
  }
  const houseLegend =
    symbols.house || getHouseLegendLabel(structureConfig.house);
  if (houseLegend) {
    legendParts.push(formatEntry(houseLegend, "house", "house"));
  }
  const structureWhitelist = new Set([
    "house",
    "well",
    "field",
    "workshop",
    "armory",
    "alchemy_lab",
    "mithril_forge",
    "brewery",
    "sawmill",
    "mine",
    "ruins",
    "watchtower",
    "temple_of_ancestors",
  ]);
  for (const [type, definition] of Object.entries(structureConfig)) {
    if (type === "house" && houseLegend) {
      continue;
    }
    if (!structureWhitelist.has(type)) {
      continue;
    }
    const count = Number(
      definition && definition.count !== undefined
        ? definition.count
        : definition,
    );
    const hasDefinition = definition && typeof definition === "object";
    if ((!Number.isFinite(count) || count <= 0) && !hasDefinition) {
      continue;
    }
    const symbol = symbols[type] || symbols.structure || "#";
    legendParts.push(formatEntry(symbol, type, type));
  }
  if (!underrealmActive) {
    const { livingLegendEntries } = require('../map/living_map');
    for (const [symbol, label, key] of livingLegendEntries(config)) legendParts.push(formatEntry(symbol, label, key));
  }
  const underrealmConfig = config.underrealm || {};
  const discoveryConfig = underrealmConfig.discovery || {};
  if (underrealmConfig.enabled !== false && discoveryConfig.enabled !== false) {
    const gateSymbol = String(
      discoveryConfig.symbol || symbols.underrealm_gate || "O",
    );
    legendParts.push(
      formatEntry(
        gateSymbol,
        "underrealm gate",
        String(discoveryConfig.color_key || "underrealm_gate"),
      ),
    );
  }

  const merchantConfig = config.merchant || {};
  if (merchantConfig.enabled !== false) {
    legendParts.push(
      formatEntry(symbols.merchant || "M", "merchant", "merchant"),
    );
  }

  const externalCampsConfig = config.externalCamps || {};
  if (externalCampsConfig.enabled === true) {
    legendParts.push(
      formatEntry(
        symbols.external_camp_trade || "T",
        "trade camp",
        "external_camp_trade",
      ),
    );
    legendParts.push(
      formatEntry(
        symbols.external_camp_militia || "M",
        "militia camp",
        "external_camp_militia",
      ),
    );
    legendParts.push(
      formatEntry(
        symbols.external_camp_raider || "R",
        "raider camp",
        "external_camp_raider",
      ),
    );
    const caravansConfig = externalCampsConfig.caravans || {};
    if (caravansConfig.enabled !== false) {
      legendParts.push(
        formatEntry(
          symbols.external_camp_caravan || "*",
          "trade caravan",
          "external_camp_caravan",
        ),
      );
    }
  }

  const raidConfig = config.raids || {};
  const beastSymbol = getBeastSymbol(config);
  if (raidConfig.enabled === true && beastSymbol) {
    legendParts.push(formatEntry(beastSymbol, "beasts", "beast"));
  }

  const wildlifeConfig = config.wildlife || {};
  if (wildlifeConfig.enabled === true && symbols.herd) {
    legendParts.push(formatEntry(symbols.herd, "herds", "herd"));
  }

  const epicConflictConfig = config.epic_conflicts || {};
  if (!underrealmActive && epicConflictConfig.enabled !== false) {
    legendParts.push(formatEntry(symbols.nemesis || 'N', 'nemesis front', 'nemesis'));
    legendParts.push(formatEntry(symbols.siege_damage || 'x', 'siege damage', 'siege_damage'));
  }

  const terrainParts = [];
  if (terrainEnabled) {
    if (
      underrealmActive &&
      underrealmSymbols &&
      typeof underrealmSymbols === "object"
    ) {
      const pushTerrain = (symbol, label, colorKey) => {
        if (!symbol) {
          return;
        }
        terrainParts.push(formatEntry(symbol, label, colorKey));
      };
      // With the Underrealm view (display.underrealm_view) the floor is drawn in its own glyphs: the rock as a
      // mass of stone, the view's crystals, magma and rifts.
      const view = resolveUnderrealmView(config);
      const deepGlyph = (type) => underrealmViewGlyph(view, type) || underrealmSymbols[type];
      pushTerrain(deepGlyph("wall"), "rock wall", "terrain_wall");
      pushTerrain(deepGlyph("cave"), "echo cavern", "terrain_cave");
      pushTerrain(
        (underrealmTerrainConfig.corridor_symbols || {}).horizontal || underrealmSymbols.corridor,
        "dwarven tunnel",
        "terrain_corridor",
      );
      pushTerrain(deepGlyph("chasm"), "abyssal rift", "terrain_chasm");
      pushTerrain(deepGlyph("crystal"), "mana crystal", "terrain_crystal");
      pushTerrain(deepGlyph("magma"), "emberflow", "terrain_magma");
      pushTerrain(
        deepGlyph("shrine"),
        "ancestor shrine",
        "terrain_shrine",
      );
      // Water (E202): the river, deep pools, hot springs and the sinkhole; dripping water only in the view.
      pushTerrain(deepGlyph("stream"), "underground river", "terrain_stream");
      pushTerrain(deepGlyph("pool"), "deep pool", "terrain_pool");
      pushTerrain(deepGlyph("spring"), "hot spring", "terrain_spring");
      pushTerrain(deepGlyph("sinkhole"), "sinkhole", "terrain_sinkhole");
      if (view) pushTerrain(deepGlyph("drip"), "dripping water", "terrain_stream");
      pushTerrain(
        symbols.underrealm_lift_up || "↑",
        "lift to upper",
        "underrealm_lift_up",
      );
      pushTerrain(
        symbols.underrealm_lift_down || "↓",
        "lift to lower",
        "underrealm_lift_down",
      );
      pushTerrain(
        symbols.underrealm_lift_locked || "↓",
        "lift locked",
        "underrealm_lift_locked",
      );
      return { legendParts, terrainParts, weatherParts: [] };
    }
    const forestSymbols = terrainConfig.forestSymbols || {};
    const hillSymbols = terrainConfig.hillSymbols || {};
    const mountainSymbols = terrainConfig.mountainSymbols || {};
    const roadSymbols = terrainConfig.roadSymbols || {};
    const roadSpecialSymbols = terrainConfig.roadSpecialSymbols || {};
    const roadsConfig = config.roads || {};

    const pushTerrain = (symbol, label, colorKey) => {
      if (!symbol) {
        return;
      }
      terrainParts.push(formatEntry(symbol, label, colorKey));
    };

    pushTerrain(terrainSymbols.river, "river", "terrain_river");
    pushTerrain(terrainSymbols.lake, "lake", "terrain_lake");
    // The sea as salt water (FISHING.md 5.1), with its own entry once the coast's sea is the terrain `sea`.
    if (seaSettingsOf(config).terrain) pushTerrain(terrainGlyph(terrainSymbols, "sea"), "sea", "terrain_sea");
    if (roadsConfig.enabled !== false) {
      const roadSymbol = pickSymbol(roadSymbols.horizontal, null);
      pushTerrain(roadSymbol, "road", "terrain_road");
      if (roadSpecialSymbols.bridge) {
        pushTerrain(roadSpecialSymbols.bridge, "bridge", "terrain_bridge");
      }
      if (roadSpecialSymbols.ford) {
        pushTerrain(roadSpecialSymbols.ford, "ford", "terrain_ford");
      }
      // Cart tracks and footpaths (display.trails): scenery beside the roads.
      for (const [symbol, label, key] of trailsLegendEntries(config)) pushTerrain(symbol, label, key);
    }

    const mountainMedium = pickSymbol(
      mountainSymbols.medium,
      terrainSymbols.mountain,
    );
    const mountainHigh = pickSymbol(mountainSymbols.high, mountainMedium);
    pushTerrain(
      mountainMedium,
      "mountain",
      colors.map.terrain_mountain_medium
        ? "terrain_mountain_medium"
        : "terrain_mountain",
    );
    if (mountainHigh && mountainHigh !== mountainMedium) {
      pushTerrain(
        mountainHigh,
        "mountain high",
        colors.map.terrain_mountain_high
          ? "terrain_mountain_high"
          : "terrain_mountain",
      );
    }

    const hillGentle = pickSymbol(hillSymbols.primary, terrainSymbols.hill);
    const hillPronounced = pickSymbol(hillSymbols.pronounced, hillGentle);
    pushTerrain(hillGentle, "hill", "terrain_hill");
    if (hillPronounced && hillPronounced !== hillGentle) {
      pushTerrain(
        hillPronounced,
        "hill pronounced",
        colors.map.terrain_hill_pronounced
          ? "terrain_hill_pronounced"
          : "terrain_hill",
      );
    }

    // Cartography (display.cartography, with colours): open land in the glyph its look gives it (fertile land and
    // pasture as grass, told apart by colour), rock faces stippled in dots, springs at the heads of the brooks and
    // waterfalls where a river drops.
    const cartography = colors.enabled !== false ? cartographySettings(config) : null;
    const landGlyph = (type, classic) => {
      const look = cartography && cartography.land.enabled ? cartography.land.types[type] : null;
      return look && look.glyph ? look.glyph : classic;
    };
    pushTerrain(landGlyph("plain", terrainSymbols.plain), "plain", "terrain_plain");
    pushTerrain(landGlyph("fertile", terrainSymbols.fertile), "fertile", "terrain_fertile");
    pushTerrain(landGlyph("food", terrainSymbols.food), "food", "terrain_food");
    pushTerrain(landGlyph("pasture", terrainSymbols.pasture), "pasture", "terrain_pasture");
    // Relief generator terrain (E80): wet hollows, dry lee lands, rock faces and snowy peaks.
    pushTerrain(terrainSymbols.marsh || "τ", "marsh", "terrain_marsh");
    pushTerrain(landGlyph("steppe", terrainSymbols.steppe || "'"), "steppe", "terrain_steppe");
    if (cartography && cartography.scarps.enabled) {
      pushTerrain(cartographyGlyphs(config).scarp, "rock face", "carto_rock");
    } else {
      pushTerrain(terrainSymbols.scarp || "⌠", "rock face", "terrain_scarp");
    }
    if (cartography && cartography.rivers.enabled && cartography.rivers.springs) {
      pushTerrain(cartography.glyphs.spring, "spring", "carto_spring");
    }
    if (cartography && cartography.rivers.enabled && cartography.rivers.falls > 0) {
      pushTerrain(cartography.glyphs.falls, "waterfall", "carto_falls");
    }
    if (colors.map.terrain_mountain_peak) {
      pushTerrain(pickSymbol(mountainSymbols.high, mountainMedium), "peak", "terrain_mountain_peak");
    }
    // Altitude belts (display.terrain.belts): conifers on the mountain slopes, alpine meadow above the tree
    // line and the snowfield above the snow line.
    const belts = terrainConfig.belts;
    if (belts && belts.enabled !== false) {
      if (colors.map.terrain_conifer) {
        pushTerrain(pickSymbol(forestSymbols.dense, terrainSymbols.forest), "mountain forest", "terrain_conifer");
      }
      if (colors.map.terrain_alpine) pushTerrain(hillGentle, "alpine meadow", "terrain_alpine");
      if (colors.map.terrain_snow) pushTerrain(mountainMedium, "snowfield", "terrain_snow");
    }

    const forestNormal = pickSymbol(
      forestSymbols.primary,
      terrainSymbols.forest,
    );
    const forestDense = pickSymbol(forestSymbols.dense, forestNormal);
    pushTerrain(forestNormal, "forest", "terrain_forest");
    if (forestDense && forestDense !== forestNormal) {
      pushTerrain(
        forestDense,
        "forest dense",
        colors.map.terrain_forest_dense
          ? "terrain_forest_dense"
          : "terrain_forest",
      );
    }
  }

  // Weather drawn on the map as particles (display.weather_effects style `particles`): the falling particles of each
  // kind, in their colours (colour keys weather_<type>, resolved by the legend panel), above ground only; the
  // atmosphere style draws no symbol of its own.
  const weatherParts = [];
  const weatherEffects = config.display && config.display.weather_effects;
  if (!underrealmActive && weatherEffects && weatherEffects.enabled !== false && weatherEffects.style !== 'atmosphere') {
    for (const [type, label] of Object.entries(WEATHER_LABELS)) {
      const look = weatherEffects.types && weatherEffects.types[type];
      if (look && look.glyph) weatherParts.push(formatEntry(look.glyph, label, `weather_${type}`));
    }
  }

  // Ruins of a lost civilization (display.ruins), scenery of the surface map, in their own section.
  const ruinParts = underrealmActive
    ? []
    : ruinsLegendEntries(config).map(([symbol, label, key]) => formatEntry(symbol, label, key));

  // Floods and fires (REALISM.md R6), each with its switch: the marks they leave on the map for a while, not symbols
  // of their own, so they have a section after the map's.
  const { disastersLegendEntries } = require('../map/disasters_view');
  const disasterParts = underrealmActive
    ? []
    : disastersLegendEntries(config).map(([symbol, label, key]) => formatEntry(symbol, label, key));

  // Hunger and drought (STRUGGLE.md), in a section of their own after the disasters'.
  const { hardshipLegendEntries } = require('../map/hardship_view');
  const hardshipParts = underrealmActive
    ? []
    : hardshipLegendEntries(config).map(([symbol, label, key]) => formatEntry(symbol, label, key));

  return { legendParts, terrainParts, weatherParts, ruinParts, disasterParts, hardshipParts };
}

// Build footer lines containing the legend and map key.
function buildFooterLines(config, runtime) {
  const height = Math.max(0, Number(runtime.footerHeight || 0));
  if (height === 0) {
    return [];
  }

  const width = Number(runtime.totalWidth || runtime.gridWidth || 0);
  const colors = getColorConfig(config);
  const lines = [];

  const innerWidth = Math.max(0, width - 6);
  const simTitle = resolveSimulationTitle(config);
  const mottoText = pickFitting(
    [
      "⟪ DWARVEN COMMANDS ⟫",
      "ᚦ DWARVEN COMMANDS ᚦ",
      "DWARVEN COMMANDS",
      "COMMANDS",
    ],
    innerWidth,
  );
  const controlsText = pickFitting(
    [
      "ᚠ [SPACE] PAUSE ᚱ [l] LEGEND ᚨ [i] DWARF INFO ᚹ [w] WARRIOR LEAGUE ᚺ [h] TELEMETRY ᛖ [e] EVENT LOG ᚲ [←/→] PAGE/INSPECT/FILTER ᛞ [↑/↓] DEPTH/LOG ᛗ [m] MAP SAVE ᛗ [M] MAP+STRUCT ᚾ",
      "[SPACE] PAUSE  ::  [l] LEGEND  ::  [i] DWARF INFO  ::  [w] WARRIOR LEAGUE  ::  [h] TELEMETRY  ::  [e] EVENT LOG  ::  [←/→] PAGE/INSPECT/FILTER  ::  [↑/↓] DEPTH/LOG  ::  [m] MAP SAVE  ::  [M] MAP+STRUCT",
      "[SPACE] PAUSE  [l] LEGEND  [i] DWARF INFO  [w] WARRIOR LEAGUE  [h] TELEMETRY  [e] EVENT LOG  [←/→] PAGE/INSPECT/FILTER  [↑/↓] DEPTH/LOG  [m] MAP SAVE  [M] MAP+STRUCT",
    ],
    innerWidth,
  );
  const titleText = pickFitting(buildTitleOptions(simTitle), innerWidth);

  if (height >= 3) {
    lines.push(buildFrameLine(width, titleText, colors, false));
    lines.push(buildContentLine(width, controlsText, colors));
    lines.push(buildFrameLine(width, mottoText, colors, true));
  } else if (height === 2) {
    lines.push(buildContentLine(width, controlsText, colors));
    lines.push(buildFrameLine(width, mottoText, colors, true));
  } else {
    const wrapped = wrapLine(controlsText, width);
    lines.push(padRight(wrapped[0] || "", width));
  }

  while (lines.length < height) {
    lines.push(padRight("", width));
  }
  return lines.slice(0, height);
}

// Pick the first option that fits the width.
function pickFitting(options, width) {
  const list = Array.isArray(options) ? options : [];
  for (const option of list) {
    if (measureDisplayWidth(option) <= width) {
      return option;
    }
  }
  if (list.length > 0) {
    return list[list.length - 1];
  }
  return "";
}

// Resolve the simulation title for footer display.
function resolveSimulationTitle(config) {
  const display = config.display || {};
  const header = display.header || {};
  if (header && header.title) {
    return String(header.title);
  }
  return "~ ⚒️ 🍺 ~ NodeDwarves Simulation: Dig Deep, Drink Hard ~ 🍺 ⚒️ ~";
}

// Build title variants to fit smaller widths.
function buildTitleOptions(title) {
  const sanitized = sanitizeFooterTitle(title);
  if (!sanitized) {
    return ["NodeDwarves Simulation"];
  }
  return [
    sanitized,
    sanitized.replace(/^~\s*/g, "").replace(/\s*~$/g, ""),
    "NodeDwarves Simulation: Dig Deep, Drink Hard",
    "NodeDwarves Simulation",
    "NodeDwarves",
  ];
}

// Remove emoji-width ambiguity while keeping a dwarven feel.
function sanitizeFooterTitle(value) {
  let text = String(value || "").trim();
  if (!text) {
    return "";
  }
  const replacements = [
    { pattern: /⚒️/g, value: "ᚠ" },
    { pattern: /⚒/g, value: "ᚠ" },
    { pattern: /🍺/g, value: "ᛒ" },
  ];
  for (const entry of replacements) {
    text = text.replace(entry.pattern, entry.value);
  }
  text = text.replace(/[\uFE0F\u200D]/g, "");
  text = text.replace(/\p{Extended_Pictographic}/gu, "");
  text = text.replace(/\s{2,}/g, " ").trim();
  return text;
}

// Build a framed banner line with centered text.
function buildFrameLine(width, label, colors, isBottom) {
  const innerWidth = Math.max(0, width - 6);
  const text = fitDisplayLine(label, innerWidth);
  const textLen = measureDisplayWidth(text);
  const fillTotal = Math.max(0, innerWidth - textLen);
  const leftFill = Math.floor(fillTotal / 2);
  const rightFill = fillTotal - leftFill;
  const left = isBottom ? "╚═╩" : "╔═╦";
  const right = isBottom ? "╩═╝" : "╦═╗";
  const colored = text ? applyColor(text, "hud_header", colors) : "";
  return `${left}${"═".repeat(leftFill)}${colored}${"═".repeat(rightFill)}${right}`;
}

// Build a banner content line with white borders and centered controls.
function buildContentLine(width, label, colors) {
  const innerWidth = Math.max(0, width - 6);
  const text = fitDisplayLine(label, innerWidth);
  const textLen = measureDisplayWidth(text);
  const leftPad = Math.floor(Math.max(0, innerWidth - textLen) / 2);
  const rightPad = Math.max(0, innerWidth - textLen - leftPad);
  const content = padDisplayRight(
    `${" ".repeat(leftPad)}${text}${" ".repeat(rightPad)}`,
    innerWidth,
  );
  const colored = content ? applyColor(content, "hud_header", colors) : content;
  return `║ᚠ ${colored} ᚠ║`;
}

// Measure display width for a string (handles emoji/variation selectors).
function measureDisplayWidth(value) {
  const text = String(value || "");
  let width = 0;
  for (const char of text) {
    width += measureCharWidth(char);
  }
  return width;
}

// Clamp a string to the target display width without splitting emoji.
function fitDisplayLine(value, width) {
  if (width <= 0) {
    return "";
  }
  const text = String(value || "");
  let result = "";
  let used = 0;
  for (const char of text) {
    const charWidth = measureCharWidth(char);
    if (used + charWidth > width) {
      break;
    }
    result += char;
    used += charWidth;
  }
  return result;
}

// Pad a string to a target display width.
function padDisplayRight(value, width) {
  const text = String(value || "");
  const length = measureDisplayWidth(text);
  if (length >= width) {
    return text;
  }
  return `${text}${" ".repeat(width - length)}`;
}

// Determine display width for a single character.
function measureCharWidth(char) {
  if (!char) {
    return 0;
  }
  if (char === "\uFE0F" || char === "\u200D") {
    return 0;
  }
  if (isWideChar(char)) {
    return 2;
  }
  return 1;
}

// Rough wide-character detection (emoji + CJK blocks).
function isWideChar(char) {
  if (/\p{Extended_Pictographic}/u.test(char)) {
    return true;
  }
  const code = char.codePointAt(0) || 0;
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6))
  );
}

// Check if a resource is represented by terrain symbols.
function isTerrainMappedResource(resourceConfig, terrainSymbols, resourceId) {
  if (!resourceConfig || !resourceConfig.terrainAllowed) {
    return false;
  }
  const allowed = resourceConfig.terrainAllowed[resourceId];
  if (!Array.isArray(allowed) || allowed.length === 0) {
    return false;
  }
  if (!terrainSymbols || typeof terrainSymbols !== "object") {
    return false;
  }
  return allowed.some((type) => Boolean(terrainSymbols[type]));
}

// Build a label for house level symbols.
function getHouseLegendLabel(houseConfig) {
  if (
    !houseConfig ||
    !houseConfig.levels ||
    typeof houseConfig.levels !== "object"
  ) {
    return "";
  }
  const levels = Object.keys(houseConfig.levels)
    .map((key) => Number(key))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (levels.length === 0) {
    return "";
  }
  const min = levels[0];
  const max = levels[levels.length - 1];
  if (min === max) {
    return String(min);
  }
  return `${min}-${max}`;
}

// Resolve the symbol used for raid beasts.
function getBeastSymbol(config) {
  const symbols = config.symbols || {};
  if (symbols.beast) {
    return String(symbols.beast);
  }
  const raidConfig = config.raids || {};
  if (raidConfig.symbol) {
    return String(raidConfig.symbol);
  }
  return "";
}

module.exports = { buildFooterLines, buildLegendSections, getBeastSymbol };
