'use strict';

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { padRight, clamp } = require('../../utils');
const { fitLine, wrapLine } = require('../format');
const { getClanLabel, getClanEffects } = require('../../identity/clans');
const { buildLocalizedLore, capitalize, describeMorale, resolveRoleLabel } = require('../../identity/dwarf_lore');
const { createDwarfIdentityCache, resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { findNearestPlace } = require('../../identity/place_identity');
const { ensureDwarfSocialState } = require('../../simulation/culture/social_drama');
const { getDwarfBiography } = require('../../simulation/narrative/experience_ledger');
const { getDwarfNemesisMemory } = require('../../simulation/conflict/epic_conflicts');
const { translator, slugKey, languageOf } = require('../../i18n');
const { translateEventText } = require('../event_text');
const { resolveYearTicks } = require('../../telemetry/vitals');

const SECTION_RUNES = {
  PROFILE: 'ᚦ',
  STATUS: 'ᚨ',
  STATS: 'ᚱ',
  CLAN: 'ᚲ',
  CHARACTER: 'ᛉ',
  SOCIAL: 'ᛖ',
  'LIVED HISTORY': 'ᛞ',
  'INHERITED LORE': 'ᛟ',
};

// Build an inspect panel descriptor when enabled.
function buildInspectPanel(state, config, runtime) {
  const uiConfig = (config.display && config.display.inspect_panel) || {};
  if (uiConfig.enabled === false) {
    return null;
  }
  const inspectState = state && state.ui ? state.ui.inspect : null;
  if (!inspectState || !inspectState.open) {
    return null;
  }

  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  if (gridWidth <= 0 || gridHeight <= 0) {
    return null;
  }

  const targetWidth = Number(uiConfig.width || 50);
  const targetHeight = Number(uiConfig.height || 12);
  const width = clamp(Math.floor(targetWidth), 26, gridWidth);
  const height = clamp(Math.floor(targetHeight), 10, gridHeight);
  const innerWidth = Math.max(1, width - 6);
  const contentWidth = Math.max(1, innerWidth - 1);
  const innerHeight = Math.max(1, height - 2);

  const dwarves = Array.isArray(state.dwarves) ? state.dwarves : [];
  const ids = Array.isArray(inspectState.ids) ? inspectState.ids : [];
  const total = ids.length;
  const index = total > 0 ? clamp(Number(inspectState.index || 0), 0, total - 1) : 0;
  const id = total > 0 ? ids[index] : null;
  const dwarf = id ? dwarves.find((entry) => entry.id === id) : null;

  const lines = buildInspectLines(dwarf, index, total, state, config, contentWidth, innerHeight);
  const panelLines = buildPanelBox(lines, innerWidth, contentWidth);

  const x = Math.max(0, Math.floor((gridWidth - width) / 2));
  const y = Math.max(0, Math.floor((gridHeight - height) / 2));

  return {
    lines: panelLines,
    x,
    y,
    width,
    height,
  };
}

// Build inner lines for the inspect panel.
function buildInspectLines(dwarf, index, total, state, config, width, height) {
  // Keys live in the key bar of the map frame, so every row holds content.
  const maxContent = Math.max(0, height);
  const content = [];
  const tr = translator(config);
  // A value word (mood, role, stage, virtue, flaw) in the config's language; unknown words stay as they are.
  const word = (group, value) => tr(`panels.inspect.${group}.${slugKey(value)}`, null, value);
  const field = (key, value) => `${tr(`panels.inspect.fields.${key}`)}: ${value}`;

  if (!dwarf) {
    pushLine(content, tr('panels.inspect.none'), width);
  } else {
    const identityCache = createDwarfIdentityCache();
    const identity = resolveDwarfIdentity(dwarf, state, config, { cache: identityCache });
    // Descriptive lore in the sheet's language (English is buildDwarfLore itself); names and houses never change.
    const lore = buildLocalizedLore(dwarf, state, config);
    const displayName = identity.displayName;
    const morale = capitalize(word('moods', describeMorale(dwarf.state ? dwarf.state.morale : 0)));
    const role = capitalize(word('roles', resolveRoleLabel(dwarf)));
    const age = tr('panels.inspect.age_years', { count: Math.floor(Number(dwarf.ageTicks || 0) / resolveYearTicks(config)) });
    const stage = capitalize(word('stages', dwarf.lifeStage ? String(dwarf.lifeStage) : 'unknown'));
    const clanId = dwarf.clanId ? String(dwarf.clanId) : '';
    const clanLabel = clanId ? getClanLabel(config, clanId) : tr('panels.inspect.unbound');
    const clanEffects = formatClanEffects(config, clanId, tr) || tr('panels.inspect.none_value');
    const fatigue = clampUnit(dwarf.state ? dwarf.state.fatigue : 0);
    const stress = clampUnit(dwarf.state ? dwarf.state.stress : 0);
    const moraleValue = clampUnit(dwarf.state ? dwarf.state.morale : 0);
    const strength = clampUnit(lore.baseStrength + (1 - fatigue) * 0.15 - stress * 0.1);
    const dexterity = clampUnit(lore.baseDexterity + (1 - stress) * 0.15 - fatigue * 0.1);
    const nearestVillage = findNearestPlace(state, dwarf, ['village']);

    pushCartiglio(content, lore, index, total, width, tr, languageOf(config));
    content.push({ text: '', colorKey: null, separator: true });
    pushRuneBanner(content, lore.runes, width);

    // Section titles stay the English ids (they pick the rune); the shown title is translated.
    pushSection(content, 'PROFILE', width, [
      field('name', displayName),
      field('house', capitalize(identity.house)),
      formatTwoColumn(field('title', capitalize(lore.title)), field('rank', capitalize(lore.rank)), width),
      field('archetype', capitalize(lore.archetype)),
      field('home', nearestVillage ? nearestVillage.name : tr('panels.inspect.uncharted')),
    ], tr);

    const statusLines = [
      formatTwoColumn(field('role', role), field('mood', morale), width),
      formatTwoColumn(field('age', age), field('stage', stage), width),
    ];
    const statLines = [
      formatStatLine(tr('panels.inspect.stats.strength'), strength, 14, width),
      formatStatLine(tr('panels.inspect.stats.dexterity'), dexterity, 14, width),
      formatStatLine(tr('panels.inspect.stats.morale'), moraleValue, 14, width),
    ];
    pushDualSection(content, 'STATS', statLines, 'STATUS', statusLines, width, tr);

    const biography = getDwarfBiography(state, config, dwarf.id);
    const socialLines = buildSocialSectionLines(dwarf, state, config, identityCache, tr);
    const nemesisMemory = getDwarfNemesisMemory(state, dwarf.id);
    pushSectionWrapped(content, 'LIVED HISTORY', width, buildBiographyLines(biography, socialLines, nemesisMemory, tr, word, config), 6, tr);

    const legacyLines = [];
    if (lore.oath) legacyLines.push(field('oath', capitalize(lore.oath)));
    if (lore.vow) legacyLines.push(field('vow', capitalize(lore.vow)));
    if (lore.motto) legacyLines.push(field('motto', capitalize(lore.motto)));
    if (lore.blazon) legacyLines.push(field('blazon', capitalize(lore.blazon)));
    if (lore.saga && lore.saga.length > 0) {
      legacyLines.push(field('saga', capitalize(lore.saga[0])));
      if (lore.saga[1]) legacyLines.push(field('saga', capitalize(lore.saga[1])));
    }
    pushSectionWrapped(content, 'INHERITED LORE', width, legacyLines, 2, tr);

    pushSectionWrappedFixed(content, 'CLAN', width, [
      field('clan', clanLabel),
      field('legacy', clanEffects),
    ], 2, tr);

    const traits = lore.traits.map((trait) => capitalize(trait));
    pushSection(content, 'CHARACTER', width, [
      field('traits', traits.join(', ')),
      formatTwoColumn(field('virtue', capitalize(word('virtues', lore.virtue))), field('flaw', capitalize(word('flaws', lore.flaw))), width),
      field('totem', capitalize(lore.totem)),
      field('taboo', capitalize(lore.taboo)),
      field('mark', capitalize(lore.mark)),
    ], tr);
    pushSection(content, 'SOCIAL', width, socialLines, tr);

    if (content.length > 0) {
      content.push({ text: '', colorKey: null });
    }
    pushRuneBanner(content, lore.runes, width);
  }

  const trimmed = content.slice(0, maxContent);
  while (trimmed.length < maxContent) {
    trimmed.push({ text: '', colorKey: null });
  }
  return trimmed.map((entry) => ({
    text: fitLine(entry.text, width),
    colorKey: entry.colorKey || null,
    hint: entry.hint === true,
  }));
}

// Build factual lived-history rows separately from inherited lore. `word(group, value)` shows a state code (saga
// role, scar, nemesis outcome and branch) in the sheet's language; English keeps the code as stored.
function buildBiographyLines(biography, socialLines, nemesisMemory = [], tr = translator(null), word = (group, value) => value, config = null) {
  const lines = [];
  const field = (key, value) => `${tr(`panels.inspect.fields.${key}`)}: ${value}`;
  const none = tr('panels.inspect.none_value');
  const defining = biography && biography.definingDeed;
  lines.push(field('defining', defining ? formatBiographyDeed(defining, tr, config) : tr('panels.inspect.none_witnessed')));
  const recent = biography && Array.isArray(biography.recentDeeds) ? biography.recentDeeds : [];
  for (const deed of recent.slice(0, 2)) lines.push(field('recent', formatBiographyDeed(deed, tr, config)));
  const saga = biography && Array.isArray(biography.activeSagaRoles) ? biography.activeSagaRoles[0] : null;
  const scars = biography && Array.isArray(biography.scars) ? biography.scars.map((scar) => word('scars', scar)) : [];
  const sagaText = saga ? tr('panels.inspect.saga_role', { role: word('saga_roles', saga.role), saga: saga.sagaId }) : none;
  lines.push(`${field('saga', sagaText)} | ${field('scars', scars.length > 0 ? scars.join(', ') : none)}`);
  // The five tie rows come first; the incidents row closes the list.
  const ties = (Array.isArray(socialLines) ? socialLines.slice(0, 5) : [])
    .filter((line) => !line.includes('None'))
    .slice(0, 2);
  lines.push(field('relationships', ties.length > 0 ? ties.join(' | ') : tr('panels.inspect.none_active')));
  const rivalry = Array.isArray(nemesisMemory) ? nemesisMemory[0] : null;
  lines.push(field('nemesis', rivalry
    ? `${rivalry.label} | ${word('nemesis_outcomes', rivalry.outcome)}/${word('nemesis_branches', rivalry.branch)} (${rivalry.encounters})`
    : tr('panels.inspect.none_witnessed')));
  return lines;
}

// Format one deed while preserving its compact source trace in state. The summary is the stored English event
// message, shown in the sheet's language through the event-text patterns (the deed's type unlocks the typed ones).
function formatBiographyDeed(deed, tr = translator(null), config = null) {
  const count = Number(deed && deed.occurrences || 1);
  const suffix = count > 1 ? ` (x${count})` : '';
  const summary = deed && deed.summary ? translateEventText(String(deed.summary), config, deed) : tr('panels.inspect.unknown_deed');
  return `${summary}${suffix}`;
}

// Build inspect rows for the current dwarf's strongest social ties.
function buildSocialSectionLines(dwarf, state, config, identityCache, tr = translator(config)) {
  const social = ensureDwarfSocialState(dwarf, state);
  const summary = social.summary || {};
  const label = (key) => tr(`panels.inspect.fields.${key}`);
  return [
    formatSocialLinkLine(label('friend'), summary.friendId, summary.friendScore, state, config, identityCache),
    formatSocialLinkLine(label('rival'), summary.rivalId, summary.rivalScore, state, config, identityCache),
    formatSocialLinkLine(label('grudge'), summary.grudgeId, summary.grudgeScore, state, config, identityCache),
    formatSocialLinkLine(label('mentor'), summary.mentorId, summary.mentorScore, state, config, identityCache),
    formatSocialLinkLine(label('protege'), summary.protegeId, summary.protegeScore, state, config, identityCache),
    `${label('incidents')}: ${Math.max(0, Number(social.incidentCount || 0))}`,
  ];
}

// Format one social tie line with dwarf name, id, and current score.
function formatSocialLinkLine(label, targetId, score, state, config, identityCache) {
  const id = targetId ? String(targetId) : '';
  if (!id) {
    return `${label}: -`;
  }
  const identity = resolveDwarfIdentity(id, state, config, { cache: identityCache });
  return `${label}: ${identity.label} (${Number(score || 0).toFixed(1)})`;
}

// A section's shown title in the panel's language (the English id picks the rune).
function sectionTitle(title, tr) {
  return tr(`panels.inspect.sections.${slugKey(title)}`, null, String(title || ''));
}

// Push a single line into the buffer.
function pushLine(lines, value, width, colorKey = null) {
  const text = fitLine(value, width);
  lines.push({ text, colorKey });
}

// Push a section with a colored header and blank-line separation.
function pushSection(lines, title, width, entries, tr = translator(null)) {
  if (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (last && last.rune) {
      lines.push({ text: '', colorKey: null });
    } else {
      lines.push({ text: '', colorKey: null, separator: true });
    }
  }
  const rune = SECTION_RUNES[title] ? `${SECTION_RUNES[title]} ` : '';
  pushLine(lines, `${rune}${sectionTitle(title, tr)}`, width, 'hud_header');
  for (const entry of entries || []) {
    if (!entry) {
      continue;
    }
    pushLine(lines, entry, width);
  }
}

// Push a section that wraps entries to a maximum number of lines.
function pushSectionWrapped(lines, title, width, entries, maxLines, tr = translator(null)) {
  if (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (last && last.rune) {
      lines.push({ text: '', colorKey: null });
    } else {
      lines.push({ text: '', colorKey: null, separator: true });
    }
  }
  const rune = SECTION_RUNES[title] ? `${SECTION_RUNES[title]} ` : '';
  pushLine(lines, `${rune}${sectionTitle(title, tr)}`, width, 'hud_header');
  for (const entry of entries || []) {
    if (!entry) {
      continue;
    }
    const wrapped = wrapLine(entry, width);
    const limit = Math.max(1, Number(maxLines || 1));
    for (let i = 0; i < wrapped.length && i < limit; i += 1) {
      pushLine(lines, wrapped[i], width);
    }
  }
}

// Push a wrapped section while reserving space for max lines even if empty.
function pushSectionWrappedFixed(lines, title, width, entries, maxLines, tr = translator(null)) {
  if (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (last && last.rune) {
      lines.push({ text: '', colorKey: null });
    } else {
      lines.push({ text: '', colorKey: null, separator: true });
    }
  }
  const rune = SECTION_RUNES[title] ? `${SECTION_RUNES[title]} ` : '';
  pushLine(lines, `${rune}${sectionTitle(title, tr)}`, width, 'hud_header');
  const limit = Math.max(1, Number(maxLines || 1));
  for (const entry of entries || []) {
    const wrapped = entry ? wrapLine(entry, width) : [''];
    const length = Math.max(wrapped.length, limit);
    for (let i = 0; i < length; i += 1) {
      const value = wrapped[i] || '';
      pushLine(lines, value, width);
    }
  }
}

// Push two sections side by side in two columns.
function pushDualSection(lines, leftTitle, leftEntries, rightTitle, rightEntries, width, tr = translator(null)) {
  if (lines.length > 0) {
    lines.push({ text: '', colorKey: null, separator: true });
  }
  const gap = 2;
  const usable = Math.max(0, width - gap);
  const colWidth = Math.max(1, Math.floor(usable / 2));
  const leftRune = SECTION_RUNES[leftTitle] ? `${SECTION_RUNES[leftTitle]} ` : '';
  const rightRune = SECTION_RUNES[rightTitle] ? `${SECTION_RUNES[rightTitle]} ` : '';
  const headerLeft = padRight(fitLine(`${leftRune}${sectionTitle(leftTitle, tr)}`, colWidth), colWidth);
  const headerRight = padRight(fitLine(`${rightRune}${sectionTitle(rightTitle, tr)}`, colWidth), colWidth);
  pushLine(lines, `${headerLeft}${' '.repeat(gap)}${headerRight}`.trimEnd(), width, 'hud_header');

  const left = Array.isArray(leftEntries) ? leftEntries : [];
  const right = Array.isArray(rightEntries) ? rightEntries : [];
  const rows = Math.max(left.length, right.length);
  for (let i = 0; i < rows; i += 1) {
    const leftValue = left[i] || '';
    const rightValue = right[i] || '';
    pushLine(lines, formatTwoColumn(leftValue, rightValue, width), width);
  }
}

// Push the cartiglio title line.
function pushCartiglio(lines, lore, index, total, width, tr = translator(null), language = 'en') {
  // Number words exist in English only; other languages count in digits.
  const ordinal = language === 'en' ? formatOrdinal(index + 1) : String(index + 1);
  const totalWord = language === 'en' ? formatCardinal(Math.max(1, total)) : String(Math.max(1, total));
  const countText = tr('panels.inspect.count', { ordinal, total: totalWord }).toUpperCase();
  const name = String(lore.name || '').toUpperCase();
  const epithet = String(lore.epithet || '').toUpperCase();

  let text = `[ ${name} · ${epithet} ] (${countText})`;
  // Translated epithets run longer than the English ones: before dropping the epithet, other languages try the
  // count in its shortest form ("4/110"). English keeps its fallbacks unchanged.
  if (text.length > width && language !== 'en') {
    text = `[ ${name} · ${epithet} ] (${index + 1}/${Math.max(1, total)})`;
  }
  if (text.length > width) {
    text = `[ ${name} ] (${countText})`;
  }
  if (text.length > width) {
    text = `${name} (${countText})`;
  }
  if (text.length > width) {
    text = countText;
  }

  const centered = centerLine(text, width);
  pushLine(lines, centered, width, 'hud_header');
}

// Push a centered rune banner.
function pushRuneBanner(lines, value, width) {
  if (!value) {
    return;
  }
  const text = fitLine(centerLine(String(value), width), width);
  lines.push({ text, colorKey: 'hud_header', rune: true });
}

// Format a two-column row to save space.
function formatTwoColumn(left, right, width) {
  const gap = 2;
  const usable = Math.max(0, width - gap);
  const colWidth = Math.max(1, Math.floor(usable / 2));
  const leftText = padRight(fitLine(left, colWidth), colWidth);
  const rightText = padRight(fitLine(right, colWidth), colWidth);
  return `${leftText}${' '.repeat(gap)}${rightText}`.trimEnd();
}

// Center a line within the given width.
function centerLine(value, width) {
  const text = String(value || '');
  if (!text) {
    return '';
  }
  if (text.length >= width) {
    return fitLine(text, width);
  }
  const padding = Math.max(0, Math.floor((width - text.length) / 2));
  return `${' '.repeat(padding)}${text}`;
}

// Format an ordinal number for display.
function formatOrdinal(value) {
  const ordinals = [
    '', 'First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth',
    'Eleventh', 'Twelfth', 'Thirteenth', 'Fourteenth', 'Fifteenth', 'Sixteenth', 'Seventeenth', 'Eighteenth',
    'Nineteenth', 'Twentieth',
  ];
  const num = Math.max(0, Number(value || 0));
  if (num < ordinals.length) {
    return ordinals[num] || String(num);
  }
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${num}th`;
  }
  const mod10 = num % 10;
  if (mod10 === 1) {
    return `${num}st`;
  }
  if (mod10 === 2) {
    return `${num}nd`;
  }
  if (mod10 === 3) {
    return `${num}rd`;
  }
  return `${num}th`;
}

// Format a cardinal number for display.
function formatCardinal(value) {
  const cardinals = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
    'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen',
    'Nineteen', 'Twenty',
  ];
  const num = Math.max(0, Number(value || 0));
  if (num < cardinals.length) {
    return cardinals[num] || String(num);
  }
  return String(num);
}

// Clamp a number to 0..1.
function clampUnit(value) {
  return Math.min(1, Math.max(0, Number(value || 0)));
}

// Build a stat bar line with a numeric suffix.
function formatStatLine(label, value, length, width) {
  const total = Math.max(4, Number(length || 10));
  const filled = Math.round(clampUnit(value) * total);
  const bar = `${'█'.repeat(filled)}${'░'.repeat(total - filled)}`;
  const labelText = padRight(String(label || ''), 12);
  const suffix = `${filled}/${total}`;
  const base = `${labelText}: ${bar}`.trimEnd();
  if (base.length + 1 + suffix.length <= width) {
    return `${base} ${suffix}`;
  }
  return fitLine(base, width);
}

// Build a compact summary for clan effects.
function formatClanEffects(config, clanId, tr = translator(config)) {
  if (!clanId) {
    return '';
  }
  const effects = getClanEffects(config, clanId);
  if (!effects || typeof effects !== 'object') {
    return '';
  }
  const parts = [];
  const pct = (value) => `${Math.round(Number(value || 0) * 100)}%`;
  if (effects.mine_output_bonus) {
    parts.push(tr('panels.inspect.clan_effects.mine_bonus', { value: pct(effects.mine_output_bonus) }));
  }
  if (effects.mine_output_penalty) {
    parts.push(tr('panels.inspect.clan_effects.mine_penalty', { value: pct(effects.mine_output_penalty) }));
  }
  if (effects.mine_rare_chance_bonus) {
    parts.push(tr('panels.inspect.clan_effects.rare_bonus', { value: pct(effects.mine_rare_chance_bonus) }));
  }
  if (effects.build_ticks_bonus) {
    parts.push(tr('panels.inspect.clan_effects.build_speed', { value: pct(effects.build_ticks_bonus) }));
  }
  if (effects.build_cost_penalty) {
    parts.push(tr('panels.inspect.clan_effects.build_cost', { value: pct(effects.build_cost_penalty) }));
  }
  if (effects.gather_ticks_penalty) {
    parts.push(tr('panels.inspect.clan_effects.gather_speed', { value: pct(effects.gather_ticks_penalty) }));
  }
  if (effects.gather_yield_penalty) {
    const resources = Array.isArray(effects.gather_penalty_resources) && effects.gather_penalty_resources.length > 0
      ? ` (${effects.gather_penalty_resources.join(', ')})`
      : '';
    parts.push(tr('panels.inspect.clan_effects.gather_yield', { value: pct(effects.gather_yield_penalty), resources }));
  }
  if (effects.sawmill_output_penalty) {
    parts.push(tr('panels.inspect.clan_effects.sawmill', { value: pct(effects.sawmill_output_penalty) }));
  }
  if (effects.raid_defense_bonus) {
    parts.push(tr('panels.inspect.clan_effects.raid_defense', { value: pct(effects.raid_defense_bonus) }));
  }
  if (effects.raid_max_kills_bonus) {
    parts.push(tr('panels.inspect.clan_effects.raid_max', { value: pct(effects.raid_max_kills_bonus) }));
  }
  if (effects.ruins_combat_bonus) {
    parts.push(tr('panels.inspect.clan_effects.ruins_combat', { value: pct(effects.ruins_combat_bonus) }));
  }
  if (effects.ruins_hazard_reduction) {
    parts.push(tr('panels.inspect.clan_effects.ruins_hazard', { value: pct(effects.ruins_hazard_reduction) }));
  }
  if (effects.storm_cold_need_decay_bonus) {
    parts.push(tr('panels.inspect.clan_effects.needs', { value: pct(effects.storm_cold_need_decay_bonus) }));
  }
  return parts.join('; ');
}

// Build a bordered panel from inner lines.
function buildPanelBox(lines, innerWidth, contentWidth) {
  return buildFramedBox(lines, innerWidth, contentWidth);
}

// Overlay the inspect panel onto the grid.
function applyInspectPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = { buildInspectPanel, applyInspectPanel };
