'use strict';

// Explorers' Guild panel ([g], EVIDENCE.md 6.1). The list view is a board of cards: a header with the rank
// ladder and the progress to the next rank, the adults away against the rank's cap and the home reserve and
// the boons in force; then the parties on the road (each card with a three-phase trip bar and the party on it),
// the board's offers and the latest returns. Arrow keys move over the cards, Enter opens a mission's profile:
// its emblem, lore and status, the timeline, the facts (destination, party, reward, effect), the roster of the
// dwarves who went and the route on a scaled map of the terrain (or the shaft down to an Underrealm floor).
// Read-only: no RNG, no state writes (the selection and the profile's scroll live in `state.ui.guildPanel`).

const { buildFramedBox, applyFramedPanel } = require('../panels/panel_frame');
const { clamp } = require('../../utils');
const { wrapLine } = require('../format');
const { summarizeGuild, getGuildSettings } = require('../../simulation/guild/explorers_guild');
const { resolveDwarfIdentity } = require('../../identity/dwarf_identity');
const { describeBoons, missionEffect } = require('../../simulation/guild/guild_effects');
const { buildGuildGateLines } = require('./guild_gate');
const { getColorConfig } = require('../colors');
const {
  seg, rowLength, fitRow, spreadRow, joinRows, rowToLine, cut, sectionRule, shareBar,
  tripBar, tripLabels, markerColumn, phaseWords, phaseKey, slotGauge, buildCard, emblemBox, EMBLEM_WIDTH, PHASE_KEYS, RECALL_KEY,
} = require('./guild_visuals');
const { buildRouteBox } = require('./guild_route_map');
const { t, slugKey } = require('../../i18n');

// Causes each stage 2 boon lowers, worded under `guild.effects.<quantity>`.
const EFFECT_QUANTITIES = new Set(['raidDeathRate', 'huntDeathRisk', 'diseaseMortality', 'deepRaidSpawn', 'deepRaidCasualty']);

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const PHASES = new Set(['outbound', 'onSite', 'returning']);
const CARD_ROWS = 4;

// The patterns of the place and outcome phrases the guild simulation writes in English (translated at draw time).
const DEEP_PLACE = /^Underrealm depth (\d+)$/;
const SURFACE_PLACE = /^the (.+) (east|south-east|south|south-west|west|north-west|north|north-east) of V(\d+)$/;
const RECALLED_OUTCOME = /^recalled \((.*)\)$/;
const LOST_OUTCOME = /^lost, (\d+) dead$/;
const RETURNED_OUTCOME = /^returned, (\d+) lost$/;

// A number with the language's digit grouping ("1,234" in English).
function formatNumber(config, value) {
  return Number(value).toLocaleString(t(config, 'guild.number_locale'));
}

// Ticks in the short form ("42t").
function ticksShort(config, ticks) {
  return t(config, 'guild.ticks_short', { ticks });
}

// "D3" for a floor of the Underrealm, in the config's language.
function depthShort(config, depth) {
  return t(config, 'guild.depth_short', { depth });
}

// A reason the simulation gives for a hold or a recall ("food levy"), in the config's language.
function reasonText(config, reason) {
  const text = String(reason || '');
  return text ? t(config, `guild.reasons.${slugKey(text)}`, null, text) : text;
}

// A place label of the simulation ("the plain south of V1", "Underrealm depth 3") in the config's language;
// `short` gives the compact form of the mission cards (the same text in English).
function placeText(config, place, short = false) {
  const text = String(place || '');
  const deep = DEEP_PLACE.exec(text);
  if (deep) return t(config, short ? 'guild.place.depth_short' : 'guild.place.depth', { depth: deep[1] });
  const surface = SURFACE_PLACE.exec(text);
  if (!surface) return text;
  const terrain = t(config, `guild.terrain.${slugKey(surface[1])}`, null, surface[1]);
  const slug = slugKey(surface[2]);
  const direction = short
    ? t(config, `guild.directions_short.${slug}`, null, surface[2]) : t(config, `guild.directions.${slug}`, null, surface[2]);
  return t(config, short ? 'guild.place.surface_short' : 'guild.place.surface', { terrain, direction, village: surface[3] });
}

// A return's outcome ("returned, 1 lost", "recalled (food levy)") in the config's language.
function outcomeText(config, outcome) {
  const text = String(outcome || '');
  const recalled = RECALLED_OUTCOME.exec(text);
  if (recalled) return t(config, 'guild.outcome.recalled', { reason: reasonText(config, recalled[1]) });
  const lost = LOST_OUTCOME.exec(text);
  if (lost) return t(config, 'guild.outcome.lost_dead', { count: Number(lost[1]) });
  const returned = RETURNED_OUTCOME.exec(text);
  if (returned) return t(config, 'guild.outcome.returned_lost', { count: Number(returned[1]) });
  if (text === 'lost' || text === 'returned') return t(config, `guild.outcome.${text}`);
  return text;
}

// A rank's name from config (`guild.ranks[].label`) in the config's language, looked up by the rank's id.
function rankName(config, label) {
  const rank = (getGuildSettings(config).ranks || []).find((entry) => entry.label === label);
  return rank ? t(config, `guild.ranks.${rank.id}`, null, label) : String(label || '');
}

// A mission type's catalog label in the config's language.
function missionLabel(config, type, label) {
  return t(config, `guild.missions.${type}.label`, null, label || type);
}

// A dwarf's caste ("guards"), life stage ("adult") or line of work ("farming") in the config's language (the
// simulation's word as fallback).
function casteWord(config, caste) {
  return caste ? t(config, `guild.castes.${slugKey(caste)}`, null, String(caste)) : '-';
}
function stageWord(config, stage) {
  return stage ? t(config, `guild.stages.${slugKey(stage)}`, null, String(stage)) : '';
}
function lineWord(config, line) {
  return line ? t(config, `guild.lines.${slugKey(line)}`, null, String(line)) : '';
}

// Panel display settings with safe bounds (`display.guild_panel`).
function getPanelSettings(config) {
  const raw = (config && config.display && config.display.guild_panel) || {};
  const whole = (value, fallback, min, max) => (Number.isFinite(value) ? clamp(Math.floor(value), min, max) : fallback);
  return {
    cardMinWidth: whole(raw.card_min_width, 34, 24, 80),
    cardGap: whole(raw.card_gap, 2, 1, 6),
    maxColumns: whole(raw.max_columns, 3, 1, 6),
    returnsShown: whole(raw.returns_shown, 5, 0, 16),
    emblemMinHeight: whole(raw.emblem_min_height, 24, 0, 200),
    mapMinWidth: whole(raw.map_min_width, 30, 18, 120),
    missions: raw.missions && typeof raw.missions === 'object' ? raw.missions : {},
  };
}

// A mission type's card icon and emblem name.
function missionArt(settings, type) {
  const art = settings.missions[type] || {};
  return { icon: typeof art.icon === 'string' && art.icon ? art.icon.slice(0, 1) : '∙', emblem: art.emblem || 'peaks' };
}

// One effect in words: "-40% surface-raid deaths".
function effectText(effect, config = null) {
  const cause = EFFECT_QUANTITIES.has(effect.quantity) ? t(config, `guild.effects.${effect.quantity}`) : effect.quantity;
  return t(config, 'guild.effects.text', { percent: Math.round((1 - effect.factor) * 100), cause });
}

// The effect a mission grants on return, in one short phrase (null when it grants none).
function effectPhrase(config, type, long) {
  const effect = missionEffect(config, type);
  if (!effect) return null;
  const text = effectText(effect, config);
  if (effect.kind === 'seals') {
    return long
      ? t(config, 'guild.effects.seals_long', { effect: text, max: effect.maxSeals, ticks: effect.erodeTicks })
      : t(config, 'guild.effects.seals_short', { effect: text });
  }
  if (!long) return t(config, 'guild.effects.timed_short', { effect: text, ticks: effect.durationTicks });
  return t(config, effect.kind === 'chart' ? 'guild.effects.chart_long' : 'guild.effects.timed_long', { effect: text, ticks: effect.durationTicks });
}

// The mission catalog entry of an offer.
function missionOf(config, type) {
  const missions = getGuildSettings(config).missions;
  return (missions && missions[type]) || {};
}

// The offer's title with its place filled in (`short`: the compact place of the cards).
function missionTitle(config, offer, short = false) {
  const mission = missionOf(config, offer.type);
  const place = offer.place ? placeText(config, offer.place, short) : t(config, 'guild.place.wilds');
  if (!(Array.isArray(mission.titles) && mission.titles.length)) return missionLabel(config, offer.type, offer.label).replace('{place}', place);
  const index = Math.min(mission.titles.length - 1, Math.max(0, Number(offer.titleIndex || 0)));
  return t(config, `guild.missions.${offer.type}.titles.${index}`, null, String(mission.titles[index])).replace('{place}', place);
}

// The offer's lore paragraph.
function missionLore(config, offer) {
  const lore = missionOf(config, offer.type).lore;
  if (!Array.isArray(lore) || !lore.length) return '';
  const index = Math.min(lore.length - 1, Math.max(0, Number(offer.loreIndex || 0)));
  return t(config, `guild.missions.${offer.type}.lore.${index}`, null, String(lore[index]));
}

// The mission's outcome line from the catalog (null when the catalog has none).
function missionOutcome(config, type) {
  const outcome = missionOf(config, type).outcome;
  return outcome ? t(config, `guild.missions.${type}.outcome`, null, outcome) : null;
}

// Selectable cards of the panel: parties on the road first, then the board's offers.
function listGuildItems(state, config) {
  const summary = summarizeGuild(state, config);
  if (!summary) return [];
  return itemsOf(summary);
}

// Cards of a guild summary.
function itemsOf(summary) {
  return [
    ...summary.parties.map((entry) => ({ key: `p:${entry.party.id}`, kind: 'party', entry })),
    ...summary.offers.map((offer) => ({ key: `o:${offer.id}`, kind: 'offer', offer })),
  ];
}

// Panel size and content width for a runtime.
function panelGeometry(runtime) {
  const gridWidth = Math.max(0, Number(runtime.gridWidth || 0));
  const gridHeight = Math.max(0, Number(runtime.gridHeight || 0));
  const width = clamp(Math.floor(gridWidth * 0.9), Math.min(72, gridWidth), gridWidth);
  const height = clamp(Math.floor(gridHeight * 0.82), Math.min(20, gridHeight), gridHeight);
  const innerWidth = Math.max(1, width - 6);
  return { gridWidth, gridHeight, width, height, innerWidth, contentWidth: Math.max(1, innerWidth - 1), innerHeight: Math.max(1, height - 2) };
}

// Card columns and width for a content width.
function cardLayout(settings, width) {
  const columns = clamp(Math.floor((width + settings.cardGap) / (settings.cardMinWidth + settings.cardGap)), 1, settings.maxColumns);
  const cardWidth = Math.floor((width - settings.cardGap * (columns - 1)) / columns);
  return { columns, cardWidth };
}

// Grid position (row, column) of every card: parties fill the first rows, offers the rows after them.
function cardPositions(items, columns) {
  const positions = new Map();
  let row = 0;
  for (const kind of ['party', 'offer']) {
    const group = items.filter((item) => item.kind === kind);
    group.forEach((item, index) => positions.set(item.key, { row: row + Math.floor(index / columns), column: index % columns }));
    row += Math.ceil(group.length / columns);
  }
  return positions;
}

// The card next to the selected one: dx moves along the board's order, dy one card row up or down.
function guildNeighbour(state, config, runtime, dx, dy) {
  const items = listGuildItems(state, config);
  if (!items.length) return null;
  const panel = state.ui && state.ui.guildPanel;
  const index = Math.max(0, items.findIndex((item) => panel && item.key === panel.selected));
  if (dx) return items[clamp(index + dx, 0, items.length - 1)].key;
  const { columns } = cardLayout(getPanelSettings(config), panelGeometry(runtime).contentWidth);
  const positions = cardPositions(items, columns);
  const here = positions.get(items[index].key);
  const targetRow = here.row + Math.sign(dy);
  const candidates = items.filter((item) => positions.get(item.key).row === targetRow);
  if (!candidates.length) return items[index].key;
  candidates.sort((a, b) => Math.abs(positions.get(a.key).column - here.column) - Math.abs(positions.get(b.key).column - here.column));
  return candidates[0].key;
}

// The places of the board a pointer can press (DESKTOP.md step 7), in content lines and columns: a card sends the
// arrow keys that walk the board's order to it, the selected card Enter (its profile).
function guildHits(state, config, lines) {
  const panel = state.ui && state.ui.guildPanel;
  if (!panel || panel.detail) return [];
  const items = listGuildItems(state, config);
  const selected = Math.max(0, items.findIndex((item) => item.key === panel.selected));
  return lines.flatMap((line, index) => (line.cards ? line.cards.keys.map((key, column) => {
    const delta = items.findIndex((item) => item.key === key) - selected;
    const start = column * (line.cards.width + line.cards.gap);
    return { line: index, start, end: start + line.cards.width,
      input: delta === 0 ? '\r' : (delta > 0 ? '\x1b[C' : '\x1b[D').repeat(Math.abs(delta)) };
  }) : []));
}

// Panel descriptor when the guild panel is open (`options.animationMs`: the presentation clock of the gate scene).
function buildGuildPanel(state, config, runtime, options = {}) {
  const panelState = state && state.ui ? state.ui.guildPanel : null;
  if (!panelState || !panelState.open) return null;
  const geometry = panelGeometry(runtime);
  if (geometry.gridWidth <= 0 || geometry.gridHeight <= 0) return null;
  const lines = buildGuildPanelLines(state, config, geometry.contentWidth, geometry.innerHeight, options.animationMs);
  return {
    lines: buildFramedBox(lines, geometry.innerWidth, geometry.contentWidth),
    hits: guildHits(state, config, lines),
    x: Math.max(0, Math.floor((geometry.gridWidth - geometry.width) / 2)),
    y: Math.max(0, Math.floor((geometry.gridHeight - geometry.height) / 2)),
    width: geometry.width,
    height: geometry.height,
  };
}

// Content rows of the list or the profile, padded to the panel height.
function buildGuildPanelLines(state, config, width, height, animationMs) {
  const summary = summarizeGuild(state, config);
  const panelState = state.ui.guildPanel;
  let lines;
  if (!summary) {
    lines = sealedGateLines(config, width, height, animationMs);
  } else {
    const settings = getPanelSettings(config);
    const items = itemsOf(summary);
    const selected = items.find((item) => item.key === panelState.selected) || items[0] || null;
    const detail = panelState.detail ? items.find((item) => item.key === panelState.detail) : null;
    if (detail) {
      const all = detailLines(state, config, settings, summary, detail, width, height);
      const scroll = clamp(Math.floor(Number(panelState.scroll) || 0), 0, Math.max(0, all.length - height));
      lines = scrollWindow(all, scroll, height, width, config);
    } else {
      lines = listLines(state, config, settings, summary, items, selected, width, height);
    }
  }
  const trimmed = lines.slice(0, height);
  while (trimmed.length < height) trimmed.push({ text: '', colorKey: null });
  return trimmed.map((entry) => clipLine(entry, width));
}

// A line cut to the content width, its spans with it.
function clipLine(entry, width) {
  const text = String(entry.text || '');
  if (text.length <= width) return entry;
  const spans = (entry.spans || []).filter((span) => span.start < width).map((span) => ({ ...span, end: Math.min(width, span.end) }));
  return { ...entry, text: text.slice(0, width), spans };
}

// Rows of a long page from `scroll`, fitted to `height` with "more" rows where rows are hidden above or below.
function scrollWindow(lines, scroll, height, width, config = null) {
  if (lines.length <= height) return lines;
  const start = clamp(scroll, 0, Math.max(0, lines.length - height + 1));
  const above = start > 0;
  let room = height - (above ? 1 : 0);
  const below = start + room < lines.length;
  if (below) room -= 1;
  const mark = (text) => rowToLine(fitRow([seg(centre(text, width), 'menu_muted')], width));
  return [...(above ? [mark(t(config, 'guild.more_above'))] : []), ...lines.slice(start, start + room), ...(below ? [mark(t(config, 'guild.more_below'))] : [])];
}

// Scroll rows of the open mission profile beyond the panel height (0 when it fits or no profile is open).
function guildDetailMaxScroll(state, config, runtime) {
  const panelState = state && state.ui ? state.ui.guildPanel : null;
  if (!panelState || !panelState.open || !panelState.detail) return 0;
  const summary = summarizeGuild(state, config);
  if (!summary) return 0;
  const detail = itemsOf(summary).find((item) => item.key === panelState.detail);
  if (!detail) return 0;
  const geometry = panelGeometry(runtime);
  const all = detailLines(state, config, getPanelSettings(config), summary, detail, geometry.contentWidth, geometry.innerHeight);
  return Math.max(0, all.length - geometry.innerHeight);
}

// The panel of a game without the guild: the sealed gate scene filling the panel above a caption (the caption
// alone when the scene does not fit or is off).
function sealedGateLines(config, width, height, animationMs) {
  const lines = [];
  push(lines, t(config, 'guild.title'), width, 'hud_header');
  lines.push(separator());
  const caption = [];
  wrap(caption, t(config, 'guild.sealed_caption'), width, 'menu_muted');
  const scene = buildGuildGateLines(width, height - lines.length - caption.length - 1, config, animationMs);
  if (scene) {
    for (const row of scene) lines.push({ text: row.text, colorKey: null, spans: row.spans });
    lines.push({ text: '', colorKey: null });
    for (const row of caption) lines.push({ ...row, text: centre(row.text.trimEnd(), width) });
  } else lines.push(...caption);
  return lines;
}

// A text centred in a row of `width` cells.
function centre(text, width) {
  const left = Math.max(0, Math.floor((width - text.length) / 2));
  return ' '.repeat(left) + text;
}

// Header rows: the returns tally, the rank ladder with the way to the next rank, the workforce budget, the boons.
function headerLines(state, config, settings, summary, width) {
  const guildSettings = getGuildSettings(config);
  const ranks = guildSettings.ranks || [];
  const stats = summary.stats;
  const lines = [];
  const tr = (key, params) => t(config, key, params);
  const tally = [
    seg('√ ', 'menu_better'), seg(`${tr('guild.header.returned', { count: stats.completed })}  `, 'menu_muted'),
    seg('← ', 'alert_warning'), seg(`${tr('guild.header.recalled', { count: stats.recalled })}  `, 'menu_muted'),
    seg('! ', 'menu_danger'), seg(tr('guild.header.lost', { count: stats.deaths }), 'menu_muted'),
  ];
  lines.push(spreadRow([seg(tr('guild.title'), 'hud_header')], tally, width));

  const ladder = ranks.map((rank, index) => seg(index <= summary.rank ? '♦' : '∙', index <= summary.rank ? 'temple_of_ancestors' : 'menu_divider'));
  const rankRow = [...ladder, seg(`  ${tr('guild.header.rank')} `, 'menu_muted'), seg(ROMAN[summary.rank] || String(summary.rank + 1), 'menu_heading'), seg(` ${rankName(config, summary.rankLabel)}  `, 'menu_value')];
  const points = Math.round(summary.points);
  if (summary.nextRank) {
    const floor = Number((ranks[summary.rank] || {}).points) || 0;
    const share = (summary.points - floor) / Math.max(1, summary.nextRank.points - floor);
    const barWidth = clamp(Math.floor(width / 6), 8, 24);
    rankRow.push(seg('▐', 'menu_divider'), ...shareBar(share, barWidth, 'temple_of_ancestors'), seg('▌', 'menu_divider'));
    rankRow.push(seg(` ${tr('guild.header.points_of', { points: formatNumber(config, points), next: formatNumber(config, summary.nextRank.points) })}`, 'menu_value'));
    const nextLabel = seg(` ► ${rankName(config, summary.nextRank.label)}`, 'menu_muted');
    if (rowLength(rankRow) + nextLabel.text.length <= width) rankRow.push(nextLabel);
  } else {
    rankRow.push(seg(tr('guild.header.highest', { points: formatNumber(config, points) }), 'menu_value'));
  }
  lines.push(fitRow(rankRow, width));

  const w = summary.workforce;
  const gauge = [seg(`${tr('guild.header.away')} `, 'menu_muted'), ...slotGauge(w.explorers, summary.capCount, clamp(Math.floor(width / 6), 6, 24), 'armory'), seg(` ${tr('guild.header.allowed', { used: w.explorers, cap: summary.capCount })}`, 'menu_value')];
  const share = seg(` ${tr('guild.header.able_share', { percent: Math.round(summary.awayCap * 100), able: w.able })}`, 'menu_muted');
  const home = [seg(tr('guild.header.home_idle', { idle: w.homeIdle, reserve: summary.reserveCount }), 'menu_muted')];
  const fits = (left, right) => rowLength(left) + rowLength(right) + 2 <= width;
  lines.push(spreadRow(fits([...gauge, share], home) ? [...gauge, share] : gauge, home, width));

  const status = summary.hold
    ? [seg(tr('guild.header.held', { reason: reasonText(config, summary.hold) }), 'alert_warning')]
    : [seg(tr('guild.header.open'), 'menu_better'), seg(summary.fieldSeason ? tr('guild.header.field_budget') : tr('guild.header.home_before_fields', { ticks: summary.windowTicks }), 'menu_muted')];
  const boons = boonRow(state, config, settings);
  if (boons && fits(status, boons)) lines.push(spreadRow(status, boons, width));
  else {
    lines.push(fitRow(status, width));
    if (boons) lines.push(fitRow(boons, width));
  }
  return lines.map(rowToLine);
}

// The boons in force, one icon, effect and time left each (null when no effect is on in this game).
function boonRow(state, config, settings) {
  const boons = describeBoons(state, config);
  if (!boons.length) return null;
  const active = boons.filter((boon) => boon.active);
  const row = [seg(`${t(config, 'guild.header.boons')} `, 'menu_muted')];
  if (!active.length) row.push(seg(t(config, 'guild.header.boons_none'), 'menu_muted'));
  active.forEach((boon, index) => {
    if (index) row.push(seg(' · ', 'menu_divider'));
    row.push(seg(`${missionArt(settings, boon.mission).icon} `, 'armory'), seg(effectText(boon, config), 'armory'));
    if (boon.kind === 'seals') row.push(seg(` ${boon.floors.map((floor) => `${depthShort(config, floor.depth)}x${floor.seals}`).join(' ')}`, 'menu_muted'));
    else if (boon.kind === 'chart') row.push(seg(` ${boon.floors.map((floor) => `${depthShort(config, floor.depth)} ${ticksShort(config, floor.ticksLeft)}`).join(' ')}`, 'menu_muted'));
    else row.push(seg(` ${ticksShort(config, boon.ticksLeft)}`, 'menu_muted'));
  });
  return row;
}

// The card of a party on the road.
function partyCard(config, settings, entry, width, selected) {
  const { party, progress, ticksToHome } = entry;
  const offer = party.offer;
  const art = missionArt(settings, offer.type);
  const inner = width - 4;
  const info = spreadRow(
    [seg(`► ${phaseWords(party, config)}`, phaseKey(party)), seg(t(config, 'guild.card.ticks_left', { ticks: Math.max(0, Number(party.phaseTicks) || 0) }), 'menu_value')],
    [seg(t(config, 'guild.card.party_facts', { size: party.size, percent: Math.round(progress * 100), ticks: ticksToHome }), 'menu_muted')],
    inner,
  );
  return buildCard({
    width, icon: art.icon, title: missionTitle(config, offer, true), badge: depthBadge(offer, config),
    rows: [info, tripBar(offer, party, inner)],
    bottom: tripLabels(offer, inner, '─', selected ? 'menu_heading' : 'menu_divider', false, party, config),
    selected,
  });
}

// "D3" for an Underrealm mission, null on the surface.
function depthBadge(offer, config = null) {
  return offer.destination && offer.destination.depth ? depthShort(config, offer.destination.depth) : null;
}

// The card of an offer on the board.
function offerCard(state, config, settings, offer, width, selected) {
  const art = missionArt(settings, offer.type);
  const inner = width - 4;
  const rank = ROMAN[offer.rank - 1] || String(offer.rank);
  const facts = spreadRow(
    [seg(t(config, 'guild.card.offer_facts', { min: offer.sizeMin, max: offer.sizeMax, ticks: offer.totalTicks }), 'menu_muted'), seg(t(config, 'guild.card.offer_points', { points: offer.points }), 'menu_value')],
    [offer.repeat ? seg(t(config, 'guild.card.known_ground'), 'menu_muted') : seg(t(config, 'guild.card.new_ground'), 'menu_better')],
    inner,
  );
  const effect = effectPhrase(config, offer.type, false);
  const expires = Math.max(0, Number(offer.expiresTick) - Number(state.tick || 0));
  const second = spreadRow(
    effect ? [seg('+ ', 'armory'), seg(effect, 'armory')] : [seg(missionOutcome(config, offer.type) || missionLabel(config, offer.type, offer.label), 'menu_muted')],
    [seg(t(config, 'guild.card.expires', { ticks: expires }), 'menu_muted')],
    inner,
  );
  const badge = [depthBadge(offer, config), rank].filter(Boolean).join(' ');
  return buildCard({
    width, icon: art.icon, title: missionTitle(config, offer, true), badge,
    rows: [facts, second],
    bottom: tripLabels(offer, inner, '─', selected ? 'menu_heading' : 'menu_divider', false, null, config),
    selected,
  });
}

// Card rows of one group laid out on the grid; each row block carries the keys of its cards.
function cardBlocks(cards, layout) {
  const blocks = [];
  for (let start = 0; start < cards.length; start += layout.columns) {
    const group = cards.slice(start, start + layout.columns);
    const keys = group.map((card) => card.key);
    for (let row = 0; row < CARD_ROWS; row += 1) {
      blocks.push({ row: joinRows(group.map((card) => card.rows[row]), layout.gap), keys });
    }
  }
  return blocks;
}

// The list view: header, then the parties, the board and the latest returns, scrolled to the selected card.
function listLines(state, config, settings, summary, items, selected, width, height) {
  const lines = headerLines(state, config, settings, summary, width);
  lines.push(separator());
  const layout = { ...cardLayout(settings, width), gap: settings.cardGap };
  const body = [];
  const blank = () => body.push({ row: [], keys: [] });

  body.push({ row: sectionRule(t(config, 'guild.sections.on_the_road'), width, t(config, 'guild.sections.party_count', { count: summary.parties.length })), keys: [] });
  if (!summary.parties.length) body.push({ row: [seg(`  ${t(config, 'guild.empty.parties')}`, 'menu_muted')], keys: [] });
  const partyCards = summary.parties.map((entry) => {
    const key = `p:${entry.party.id}`;
    return { key, rows: partyCard(config, settings, entry, layout.cardWidth, Boolean(selected && selected.key === key)) };
  });
  body.push(...cardBlocks(partyCards, layout));
  blank();

  body.push({ row: sectionRule(t(config, 'guild.sections.board'), width, t(config, 'guild.sections.offers', { count: summary.offers.length })), keys: [] });
  if (!summary.offers.length) body.push({ row: [seg(`  ${t(config, 'guild.empty.board')}`, 'menu_muted')], keys: [] });
  const offerCards = summary.offers.map((offer) => {
    const key = `o:${offer.id}`;
    return { key, rows: offerCard(state, config, settings, offer, layout.cardWidth, Boolean(selected && selected.key === key)) };
  });
  body.push(...cardBlocks(offerCards, layout));

  if (settings.returnsShown > 0) {
    blank();
    body.push({ row: sectionRule(t(config, 'guild.sections.latest_returns'), width), keys: [] });
    if (!summary.history.length) body.push({ row: [seg(`  ${t(config, 'guild.empty.returns')}`, 'menu_muted')], keys: [] });
    const best = Math.max(1, ...summary.history.map((entry) => Number(entry.points) || 0));
    for (const entry of summary.history.slice(0, settings.returnsShown)) body.push({ row: returnRow(settings, entry, best, width, config), keys: [] });
  }

  // Keep the selected card in view: the list scrolls to its card row (with the section rule above it).
  const room = Math.max(1, height - lines.length);
  // A card row's line knows its cards (keys, width, gap), for the window's mouse.
  const rows = body.map((block) => ({ ...rowToLine(fitRow(block.row, width)),
    ...(block.keys.length ? { cards: { keys: block.keys, width: layout.cardWidth, gap: layout.gap } } : {}) }));
  let start = 0;
  if (selected && rows.length > room) {
    const first = body.findIndex((block) => block.keys.includes(selected.key));
    if (first >= 0 && first + CARD_ROWS > room - 1) start = first > 0 && !body[first - 1].keys.length ? first - 1 : first;
  }
  lines.push(...scrollWindow(rows, start, room, width, config));
  return lines;
}

// One row of the latest returns: outcome mark, mission and place, points with a small bar.
function returnRow(settings, entry, best, width, config = null) {
  const points = Number(entry.points) || 0;
  const outcome = String(entry.outcome || '');
  const mark = outcome.startsWith('recalled') ? seg('← ', 'alert_warning')
    : outcome.startsWith('lost') || Number(entry.deaths) > 0 ? seg('! ', 'menu_danger') : seg('√ ', 'menu_better');
  const size = t(config, 'guild.dwarves_short', { count: entry.size });
  const left = [seg('  '), mark, seg(`${missionArt(settings, entry.type).icon} `, 'temple_of_ancestors'), seg(missionLabel(config, entry.type, entry.label), 'menu_value'), seg(width >= 96 ? ` · ${placeText(config, entry.place)} · ${size}` : ` · ${size}`, 'menu_muted')];
  const right = [seg(`${outcomeText(config, outcome)}  `, 'menu_muted'), seg(points ? `+${points}`.padStart(5) : '    -', points ? 'menu_value' : 'menu_muted'), seg(' '), ...shareBar(points / best, 8, 'temple_of_ancestors'), seg(`  ${t(config, 'guild.at_tick', { tick: formatNumber(config, entry.endTick) })}`, 'menu_muted')];
  return spreadRow(left, right, width);
}

// The profile of one party or offer.
function detailLines(state, config, settings, summary, item, width, height) {
  const party = item.kind === 'party' ? item.entry.party : null;
  const offer = party ? party.offer : item.offer;
  const art = missionArt(settings, offer.type);
  const tick = Number(state.tick || 0);
  const rows = [];

  // Title block: emblem beside the title, status and lore when the panel is tall and wide enough.
  const phase = PHASES.has(party && party.phase) ? t(config, `guild.phases.${party.phase}`) : party && party.phase;
  const status = party
    ? (party.recalled
      ? seg(t(config, 'guild.detail.recalled_at', { tick: party.recalled.tick, reason: reasonText(config, party.recalled.reason) }), RECALL_KEY)
      : seg(t(config, 'guild.detail.on_the_road', { phase }), phaseKey(party)))
    : seg(t(config, 'guild.detail.on_the_board', { ticks: Math.max(0, offer.expiresTick - tick) }), 'menu_muted');
  const statusRow = [seg(`${art.icon} `, 'temple_of_ancestors'), seg(missionLabel(config, offer.type, offer.label), 'menu_value'), seg(t(config, 'guild.detail.rank', { rank: ROMAN[offer.rank - 1] || offer.rank }), 'menu_muted'), status];
  const withEmblem = width >= 60 && height >= settings.emblemMinHeight;
  const textWidth = withEmblem ? width - EMBLEM_WIDTH - 4 : width;
  const title = [[seg(cut(missionTitle(config, offer).toUpperCase(), textWidth), 'hud_header')], statusRow];
  const lore = missionLore(config, offer);
  const loreRows = lore ? wrapLine(lore, Math.max(1, textWidth)).slice(0, withEmblem ? 4 : 3).map((text) => [seg(text, 'weather_clear')]) : [];
  if (withEmblem) {
    const emblem = emblemBox(art.emblem);
    const right = [...title, ...loreRows];
    for (let index = 0; index < Math.max(emblem.length, right.length); index += 1) {
      rows.push(joinRows([fitRow(emblem[index] || [], EMBLEM_WIDTH + 2), fitRow(right[index] || [], textWidth)], 2));
    }
  } else {
    rows.push(...title, ...loreRows);
  }

  // Timeline: the trip bar across the panel, the phase lengths under it.
  rows.push(sectionRule(t(config, 'guild.sections.timeline'), width));
  const total = Number(offer.totalTicks) || 0;
  const timeline = party
    ? spreadRow([seg(t(config, 'guild.detail.left_at', { tick: formatNumber(config, party.departTick) }), 'menu_muted')],
      [seg(`${Math.round(item.entry.progress * 100)}%`, 'menu_value'), seg(t(config, 'guild.detail.home_in', { ticks: item.entry.ticksToHome, at: formatNumber(config, tick + item.entry.ticksToHome) }), 'menu_muted')], width)
    : spreadRow([seg(t(config, 'guild.detail.if_now'), 'menu_muted')], [seg(t(config, 'guild.detail.in_all', { ticks: total, at: formatNumber(config, tick + total) }), 'menu_muted')], width);
  rows.push(timeline);
  if (party) rows.push(nowPointer(offer, party, width, config));
  rows.push(tripBar(offer, party, width), tripLabels(offer, width, ' ', null, true, party, config));

  // Facts and roster on the left, the route on the right (below them on a narrow panel).
  const mapWidth = clamp(Math.floor(width * 0.42), settings.mapMinWidth, 64);
  const twoColumns = width - mapWidth - 2 >= 40;
  const leftWidth = twoColumns ? width - mapWidth - 2 : width;
  const left = [...factRows(state, config, summary, offer, party, leftWidth), ...rosterRows(state, config, item, offer, party, leftWidth)];
  const colorMap = getColorConfig(config).map || {};
  if (twoColumns) {
    const mapHeight = clamp(Math.max(left.length, height - rows.length), 7, 18);
    const route = buildRouteBox(state, config, offer, party, mapWidth, mapHeight, colorMap) || [];
    for (let index = 0; index < Math.max(left.length, route.length); index += 1) {
      rows.push(joinRows([fitRow(left[index] || [], leftWidth), fitRow(route[index] || [], mapWidth)], 2));
    }
  } else {
    rows.push(...left);
    const route = buildRouteBox(state, config, offer, party, Math.min(width, 64), 12, colorMap);
    if (route) rows.push(...route);
  }
  return rows.map((row) => rowToLine(fitRow(row, width)));
}

// The row above the trip bar pointing at the party: "▼ AT WORK 2/3 · 42 of 84t done, 42t left".
function nowPointer(offer, party, width, config = null) {
  const column = markerColumn(offer, party, width);
  const left = Math.max(0, Number(party.phaseTicks) || 0);
  const length = party.recalled ? left : (party.phase === 'onSite' ? Number(offer.workTicks) : Number(offer.outboundTicks)) || 0;
  const detail = party.recalled
    ? t(config, 'guild.detail.from_home', { ticks: left })
    : t(config, 'guild.detail.done', { done: Math.max(0, length - left), length, left });
  const label = [seg(phaseWords(party, config), phaseKey(party)), seg(detail, 'menu_value')];
  const size = rowLength(label);
  // The pointer sits above the party; the words run right of it, or end at it when the bar's end is near.
  if (column + 2 + size <= width) return [seg(' '.repeat(column)), seg('▼ ', 'guild_rune_glow'), ...label];
  return fitRow([seg(' '.repeat(Math.max(0, column - size - 1))), ...label, seg(' ▼', 'guild_rune_glow')], width);
}

// Labelled fact rows: destination, party, reward (with the share of the way to the next rank), effect, outcome.
function factRows(state, config, summary, offer, party, width) {
  const rows = [sectionRule(t(config, 'guild.sections.mission'), width)];
  const label = (name, parts) => {
    const room = Math.max(1, width - 12);
    const text = parts.map((part) => part.text).join('');
    if (text.length <= room) return rows.push([seg(name.padEnd(12), 'menu_muted'), ...parts]);
    const key = parts.length === 1 ? parts[0].key : null;
    wrapLine(text, room).forEach((line, index) => rows.push([seg((index ? '' : name).padEnd(12), 'menu_muted'), seg(line, key)]));
    return rows.length;
  };
  const where = offer.destination && offer.destination.depth
    ? t(config, 'guild.facts.where_deep', { depth: offer.destination.depth })
    : t(config, 'guild.facts.where_surface', {
      place: placeText(config, offer.place),
      steps: offer.destination ? offer.destination.steps : '?',
      village: offer.destination ? offer.destination.villageId : '?',
    });
  label(t(config, 'guild.facts.destination'), [seg(where, 'menu_value')]);
  const size = party ? t(config, 'guild.facts.dwarves', { count: party.size }) : t(config, 'guild.facts.dwarves_range', { min: offer.sizeMin, max: offer.sizeMax });
  label(t(config, 'guild.facts.party'), [seg(size, 'menu_value'), seg(t(config, 'guild.facts.who'), 'menu_muted')]);
  const points = party && Number.isFinite(Number(party.points)) ? Number(party.points) : Number(offer.points);
  const next = summary.nextRank;
  const toNext = next ? Math.max(1, next.points - summary.points) : 0;
  label(t(config, 'guild.facts.reward'), [
    seg(t(config, party ? 'guild.facts.reward_party' : 'guild.facts.reward_offer', { points }), 'temple_of_ancestors'),
    seg(party ? t(config, 'guild.facts.rated_party', { count: party.size }) : t(config, 'guild.facts.rated_offer'), 'menu_muted'),
    seg(offer.repeat ? t(config, 'guild.facts.halved') : '', 'menu_muted'),
    seg(next ? t(config, 'guild.facts.to_next', { percent: Math.min(100, Math.round((points / toNext) * 100)), rank: rankName(config, next.label) }) : '', 'menu_muted'),
  ]);
  const effect = effectPhrase(config, offer.type, true);
  if (effect) label(t(config, 'guild.facts.effect'), [seg(effect, 'armory')]);
  label(t(config, 'guild.facts.outcome'), [seg(missionOutcome(config, offer.type) || t(config, 'guild.facts.route_knowledge'), 'menu_muted')]);
  return rows;
}

// The party roster: name, caste, life stage and the dwarf's best line of work; for an offer, who may go.
function rosterRows(state, config, item, offer, party, width) {
  if (!party) {
    const text = t(config, 'guild.facts.who_goes', { min: offer.sizeMin, max: offer.sizeMax });
    return [sectionRule(t(config, 'guild.sections.who_goes'), width), ...wrapLine(text, Math.max(1, width)).map((line) => [seg(line, 'menu_muted')])];
  }
  const ids = new Set(party.memberIds);
  const alive = (state.dwarves || []).filter((dwarf) => ids.has(dwarf.id));
  const lost = party.memberIds.length - alive.length;
  const count = lost > 0 ? t(config, 'guild.sections.party_count_lost', { count: alive.length, lost }) : t(config, 'guild.sections.party_count', { count: alive.length });
  const rows = [sectionRule(t(config, 'guild.sections.party'), width, count)];
  const nameWidth = clamp(width - 34, 12, 28);
  for (const dwarf of alive) {
    const name = resolveDwarfIdentity(dwarf, state, config).displayName;
    const skill = bestSkill(dwarf);
    rows.push([
      seg('☻ ', 'guild_rune_glow'), seg(cut(name, nameWidth).padEnd(nameWidth), 'menu_value'),
      seg(` ${casteWord(config, dwarf.caste).padEnd(9)}`, 'menu_muted'), seg(` ${stageWord(config, dwarf.lifeStage).padEnd(6)}`, 'menu_muted'),
      seg(` ${(skill ? lineWord(config, skill.line) : '').padEnd(9)} `, 'menu_muted'), ...(skill ? shareBar(skill.value, 5, 'armory') : []),
    ]);
  }
  return rows;
}

// A dwarf's strongest line of work (null without experience).
function bestSkill(dwarf) {
  const experience = dwarf && dwarf.experience ? Object.entries(dwarf.experience) : [];
  let best = null;
  for (const [line, value] of experience) {
    const share = clamp(Number(value) || 0, 0, 1);
    if (share > 0 && (!best || share > best.value)) best = { line, value: share };
  }
  return best;
}

// Push one plain row.
function push(lines, text, width, colorKey) {
  lines.push({ text: cut(String(text || ''), width), colorKey });
}

// Push a wrapped paragraph.
function wrap(lines, text, width, colorKey) {
  for (const row of wrapLine(String(text || ''), Math.max(1, width))) push(lines, row, width, colorKey);
}

// A divider row.
function separator() {
  return { text: '', colorKey: null, separator: true };
}

// Overlay the panel onto the grid.
function applyGuildPanel(grid, panel, colors, config) {
  applyFramedPanel(grid, panel, colors, config);
}

module.exports = {
  buildGuildPanel, applyGuildPanel, listGuildItems, missionTitle, guildNeighbour, guildDetailMaxScroll,
};
