'use strict';

// Explorers' Guild panel ([g], EVIDENCE.md 6.1). The list view is a board of cards: a header with the rank
// ladder and the progress to the next rank, the adults away against the rank's cap and the home reserve and
// the boons in force; then the parties on the road (each card with a three-phase trip bar and the party on it),
// the board's offers and the latest returns. Arrow keys move over the cards, Enter opens a mission's profile:
// its emblem, lore and status, the timeline, the facts (destination, party, reward, effect), the roster of the
// dwarves who went and the route on a scaled map of the terrain (or the shaft down to an Underrealm floor).
// Read-only: no RNG, no state writes (the selection and the profile's scroll live in `state.ui.guildPanel`).

const { buildFramedBox, applyFramedPanel } = require('./panel_frame');
const { clamp } = require('../utils');
const { wrapLine } = require('./format');
const { summarizeGuild, getGuildSettings } = require('../simulation/explorers_guild');
const { resolveDwarfIdentity } = require('../dwarf_identity');
const { describeBoons, missionEffect } = require('../simulation/guild_effects');
const { buildGuildGateLines } = require('./guild_gate');
const { getColorConfig } = require('./colors');
const {
  seg, rowLength, fitRow, spreadRow, joinRows, rowToLine, cut, sectionRule, shareBar,
  tripBar, tripLabels, markerColumn, phaseWords, phaseKey, slotGauge, buildCard, emblemBox, EMBLEM_WIDTH, PHASE_KEYS, RECALL_KEY,
} = require('./guild_visuals');
const { buildRouteBox } = require('./guild_route_map');

// Plain words for the cause each stage 2 boon lowers.
const EFFECT_WORDS = {
  raidDeathRate: 'surface-raid deaths',
  huntDeathRisk: 'hunting deaths',
  diseaseMortality: 'disease deaths',
  deepRaidSpawn: 'deep raids',
  deepRaidCasualty: 'deep-raid casualties',
};

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const PHASES = { outbound: 'on the way', onSite: 'at work', returning: 'coming home' };
const CARD_ROWS = 4;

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
function effectText(effect) {
  return `-${Math.round((1 - effect.factor) * 100)}% ${EFFECT_WORDS[effect.quantity] || effect.quantity}`;
}

// The effect a mission grants on return, in one short phrase (null when it grants none).
function effectPhrase(config, type, long) {
  const effect = missionEffect(config, type);
  if (!effect) return null;
  if (effect.kind === 'seals') {
    return long
      ? `${effectText(effect)} on this floor per seal, up to ${effect.maxSeals}; one wears away every ${effect.erodeTicks} ticks`
      : `${effectText(effect)} per seal`;
  }
  if (effect.kind === 'chart') {
    return long ? `${effectText(effect)} on this floor for ${effect.durationTicks} ticks after the return (redrawn, never stacked)` : `${effectText(effect)}, ${effect.durationTicks}t`;
  }
  return long ? `${effectText(effect)} for ${effect.durationTicks} ticks after the return (renewed, never stacked)` : `${effectText(effect)}, ${effect.durationTicks}t`;
}

// The mission catalog entry of an offer.
function missionOf(config, type) {
  const missions = getGuildSettings(config).missions;
  return (missions && missions[type]) || {};
}

// The offer's title with its place filled in.
function missionTitle(config, offer) {
  const mission = missionOf(config, offer.type);
  const titles = Array.isArray(mission.titles) && mission.titles.length ? mission.titles : [offer.label || offer.type];
  const template = titles[Math.min(titles.length - 1, Math.max(0, Number(offer.titleIndex || 0)))];
  return String(template).replace('{place}', offer.place || 'the wilds');
}

// The offer's lore paragraph.
function missionLore(config, offer) {
  const lore = missionOf(config, offer.type).lore;
  if (!Array.isArray(lore) || !lore.length) return '';
  return String(lore[Math.min(lore.length - 1, Math.max(0, Number(offer.loreIndex || 0)))]);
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

// Panel descriptor when the guild panel is open (`options.animationMs`: the presentation clock of the gate scene).
function buildGuildPanel(state, config, runtime, options = {}) {
  const panelState = state && state.ui ? state.ui.guildPanel : null;
  if (!panelState || !panelState.open) return null;
  const geometry = panelGeometry(runtime);
  if (geometry.gridWidth <= 0 || geometry.gridHeight <= 0) return null;
  const lines = buildGuildPanelLines(state, config, geometry.contentWidth, geometry.innerHeight, options.animationMs);
  return {
    lines: buildFramedBox(lines, geometry.innerWidth, geometry.contentWidth),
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
      lines = scrollWindow(all, scroll, height, width);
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
function scrollWindow(lines, scroll, height, width) {
  if (lines.length <= height) return lines;
  const start = clamp(scroll, 0, Math.max(0, lines.length - height + 1));
  const above = start > 0;
  let room = height - (above ? 1 : 0);
  const below = start + room < lines.length;
  if (below) room -= 1;
  const mark = (text) => rowToLine(fitRow([seg(centre(text, width), 'menu_muted')], width));
  return [...(above ? [mark('▲ more above ▲')] : []), ...lines.slice(start, start + room), ...(below ? [mark('▼ more below ▼')] : [])];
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
  push(lines, "EXPLORERS' GUILD", width, 'hud_header');
  lines.push(separator());
  const caption = [];
  wrap(caption, 'No guild hall stands in this colony yet: the Explorers\' Guild is off in this game (guild.enabled).', width, 'menu_muted');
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
  const tally = [
    seg('√ ', 'menu_better'), seg(`${stats.completed} returned  `, 'menu_muted'),
    seg('← ', 'alert_warning'), seg(`${stats.recalled} recalled  `, 'menu_muted'),
    seg('! ', 'menu_danger'), seg(`${stats.deaths} lost`, 'menu_muted'),
  ];
  lines.push(spreadRow([seg("EXPLORERS' GUILD", 'hud_header')], tally, width));

  const ladder = ranks.map((rank, index) => seg(index <= summary.rank ? '♦' : '∙', index <= summary.rank ? 'temple_of_ancestors' : 'menu_divider'));
  const rankRow = [...ladder, seg('  Rank ', 'menu_muted'), seg(ROMAN[summary.rank] || String(summary.rank + 1), 'menu_heading'), seg(` ${summary.rankLabel}  `, 'menu_value')];
  const points = Math.round(summary.points);
  if (summary.nextRank) {
    const floor = Number((ranks[summary.rank] || {}).points) || 0;
    const share = (summary.points - floor) / Math.max(1, summary.nextRank.points - floor);
    const barWidth = clamp(Math.floor(width / 6), 8, 24);
    rankRow.push(seg('▐', 'menu_divider'), ...shareBar(share, barWidth, 'temple_of_ancestors'), seg('▌', 'menu_divider'));
    rankRow.push(seg(` ${points.toLocaleString('en-US')} / ${summary.nextRank.points.toLocaleString('en-US')} pts`, 'menu_value'));
    const nextLabel = seg(` ► ${summary.nextRank.label}`, 'menu_muted');
    if (rowLength(rankRow) + nextLabel.text.length <= width) rankRow.push(nextLabel);
  } else {
    rankRow.push(seg(`${points.toLocaleString('en-US')} pts · highest rank`, 'menu_value'));
  }
  lines.push(fitRow(rankRow, width));

  const w = summary.workforce;
  const gauge = [seg('Away ', 'menu_muted'), ...slotGauge(w.explorers, summary.capCount, clamp(Math.floor(width / 6), 6, 24), 'armory'), seg(` ${w.explorers} of ${summary.capCount} allowed`, 'menu_value')];
  const share = seg(` (${Math.round(summary.awayCap * 100)}% of ${w.able} able)`, 'menu_muted');
  const home = [seg(`idle at home ${w.homeIdle} · reserve ${summary.reserveCount}`, 'menu_muted')];
  const fits = (left, right) => rowLength(left) + rowLength(right) + 2 <= width;
  lines.push(spreadRow(fits([...gauge, share], home) ? [...gauge, share] : gauge, home, width));

  const status = summary.hold
    ? [seg(`Departures held: ${summary.hold}`, 'alert_warning')]
    : [seg('Departures open', 'menu_better'), seg(summary.fieldSeason ? ' · field season budget' : ` · home before the fields (${summary.windowTicks}t)`, 'menu_muted')];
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
  const row = [seg('Boons ', 'menu_muted')];
  if (!active.length) row.push(seg('none in force', 'menu_muted'));
  active.forEach((boon, index) => {
    if (index) row.push(seg(' · ', 'menu_divider'));
    row.push(seg(`${missionArt(settings, boon.mission).icon} `, 'armory'), seg(effectText(boon), 'armory'));
    if (boon.kind === 'seals') row.push(seg(` ${boon.floors.map((floor) => `D${floor.depth}x${floor.seals}`).join(' ')}`, 'menu_muted'));
    else if (boon.kind === 'chart') row.push(seg(` ${boon.floors.map((floor) => `D${floor.depth} ${floor.ticksLeft}t`).join(' ')}`, 'menu_muted'));
    else row.push(seg(` ${boon.ticksLeft}t`, 'menu_muted'));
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
    [seg(`► ${phaseWords(party)}`, phaseKey(party)), seg(` · ${Math.max(0, Number(party.phaseTicks) || 0)}t left`, 'menu_value')],
    [seg(`${party.size} dw · ${Math.round(progress * 100)}% · home ${ticksToHome}t`, 'menu_muted')],
    inner,
  );
  return buildCard({
    width, icon: art.icon, title: missionTitle(config, offer), badge: depthBadge(offer),
    rows: [info, tripBar(offer, party, inner)],
    bottom: tripLabels(offer, inner, '─', selected ? 'menu_heading' : 'menu_divider', false, party),
    selected,
  });
}

// "D3" for an Underrealm mission, null on the surface.
function depthBadge(offer) {
  return offer.destination && offer.destination.depth ? `D${offer.destination.depth}` : null;
}

// The card of an offer on the board.
function offerCard(state, config, settings, offer, width, selected) {
  const art = missionArt(settings, offer.type);
  const inner = width - 4;
  const rank = ROMAN[offer.rank - 1] || String(offer.rank);
  const facts = spreadRow(
    [seg(`${offer.sizeMin}-${offer.sizeMax} dw · ${offer.totalTicks}t · `, 'menu_muted'), seg(`≤${offer.points} pts`, 'menu_value')],
    [offer.repeat ? seg('known ground', 'menu_muted') : seg('new ground', 'menu_better')],
    inner,
  );
  const effect = effectPhrase(config, offer.type, false);
  const expires = Math.max(0, Number(offer.expiresTick) - Number(state.tick || 0));
  const second = spreadRow(
    effect ? [seg('+ ', 'armory'), seg(effect, 'armory')] : [seg(missionOf(config, offer.type).outcome || offer.label, 'menu_muted')],
    [seg(`${expires}t left`, 'menu_muted')],
    inner,
  );
  const badge = [depthBadge(offer), rank].filter(Boolean).join(' ');
  return buildCard({
    width, icon: art.icon, title: missionTitle(config, offer), badge,
    rows: [facts, second],
    bottom: tripLabels(offer, inner, '─', selected ? 'menu_heading' : 'menu_divider'),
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

  body.push({ row: sectionRule('ON THE ROAD', width, `(${summary.parties.length})`), keys: [] });
  if (!summary.parties.length) body.push({ row: [seg('  No party is away.', 'menu_muted')], keys: [] });
  const partyCards = summary.parties.map((entry) => {
    const key = `p:${entry.party.id}`;
    return { key, rows: partyCard(config, settings, entry, layout.cardWidth, Boolean(selected && selected.key === key)) };
  });
  body.push(...cardBlocks(partyCards, layout));
  blank();

  body.push({ row: sectionRule('BOARD', width, `(${summary.offers.length} offers)`), keys: [] });
  if (!summary.offers.length) body.push({ row: [seg('  The board is empty.', 'menu_muted')], keys: [] });
  const offerCards = summary.offers.map((offer) => {
    const key = `o:${offer.id}`;
    return { key, rows: offerCard(state, config, settings, offer, layout.cardWidth, Boolean(selected && selected.key === key)) };
  });
  body.push(...cardBlocks(offerCards, layout));

  if (settings.returnsShown > 0) {
    blank();
    body.push({ row: sectionRule('LATEST RETURNS', width), keys: [] });
    if (!summary.history.length) body.push({ row: [seg('  None yet.', 'menu_muted')], keys: [] });
    const best = Math.max(1, ...summary.history.map((entry) => Number(entry.points) || 0));
    for (const entry of summary.history.slice(0, settings.returnsShown)) body.push({ row: returnRow(settings, entry, best, width), keys: [] });
  }

  // Keep the selected card in view: the list scrolls to its card row (with the section rule above it).
  const room = Math.max(1, height - lines.length);
  const rows = body.map((block) => rowToLine(fitRow(block.row, width)));
  let start = 0;
  if (selected && rows.length > room) {
    const first = body.findIndex((block) => block.keys.includes(selected.key));
    if (first >= 0 && first + CARD_ROWS > room - 1) start = first > 0 && !body[first - 1].keys.length ? first - 1 : first;
  }
  lines.push(...scrollWindow(rows, start, room, width));
  return lines;
}

// One row of the latest returns: outcome mark, mission and place, points with a small bar.
function returnRow(settings, entry, best, width) {
  const points = Number(entry.points) || 0;
  const outcome = String(entry.outcome || '');
  const mark = outcome.startsWith('recalled') ? seg('← ', 'alert_warning')
    : outcome.startsWith('lost') || Number(entry.deaths) > 0 ? seg('! ', 'menu_danger') : seg('√ ', 'menu_better');
  const left = [seg('  '), mark, seg(`${missionArt(settings, entry.type).icon} `, 'temple_of_ancestors'), seg(entry.label, 'menu_value'), seg(width >= 96 ? ` · ${entry.place} · ${entry.size} dw` : ` · ${entry.size} dw`, 'menu_muted')];
  const right = [seg(`${outcome}  `, 'menu_muted'), seg(points ? `+${points}`.padStart(5) : '    -', points ? 'menu_value' : 'menu_muted'), seg(' '), ...shareBar(points / best, 8, 'temple_of_ancestors'), seg(`  t${Number(entry.endTick).toLocaleString('en-US')}`, 'menu_muted')];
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
  const status = party
    ? (party.recalled ? seg(`Recalled at tick ${party.recalled.tick} (${party.recalled.reason})`, RECALL_KEY) : seg(`On the road: ${PHASES[party.phase] || party.phase}`, phaseKey(party)))
    : seg(`On the board, expires in ${Math.max(0, offer.expiresTick - tick)} ticks`, 'menu_muted');
  const statusRow = [seg(`${art.icon} `, 'temple_of_ancestors'), seg(offer.label, 'menu_value'), seg(` · rank ${ROMAN[offer.rank - 1] || offer.rank} · `, 'menu_muted'), status];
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
  rows.push(sectionRule('TIMELINE', width));
  const total = Number(offer.totalTicks) || 0;
  const timeline = party
    ? spreadRow([seg(`left t${Number(party.departTick).toLocaleString('en-US')}`, 'menu_muted')],
      [seg(`${Math.round(item.entry.progress * 100)}%`, 'menu_value'), seg(` · home in ${item.entry.ticksToHome}t (≈ t${(tick + item.entry.ticksToHome).toLocaleString('en-US')})`, 'menu_muted')], width)
    : spreadRow([seg('if it leaves now', 'menu_muted')], [seg(`${total}t in all · home ≈ t${(tick + total).toLocaleString('en-US')}`, 'menu_muted')], width);
  rows.push(timeline);
  if (party) rows.push(nowPointer(offer, party, width));
  rows.push(tripBar(offer, party, width), tripLabels(offer, width, ' ', null, true, party));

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
function nowPointer(offer, party, width) {
  const column = markerColumn(offer, party, width);
  const left = Math.max(0, Number(party.phaseTicks) || 0);
  const length = party.recalled ? left : (party.phase === 'onSite' ? Number(offer.workTicks) : Number(offer.outboundTicks)) || 0;
  const detail = party.recalled ? ` · ${left}t from home` : ` · ${Math.max(0, length - left)} of ${length}t done, ${left}t left`;
  const label = [seg(phaseWords(party), phaseKey(party)), seg(detail, 'menu_value')];
  const size = rowLength(label);
  // The pointer sits above the party; the words run right of it, or end at it when the bar's end is near.
  if (column + 2 + size <= width) return [seg(' '.repeat(column)), seg('▼ ', 'guild_rune_glow'), ...label];
  return fitRow([seg(' '.repeat(Math.max(0, column - size - 1))), ...label, seg(' ▼', 'guild_rune_glow')], width);
}

// Labelled fact rows: destination, party, reward (with the share of the way to the next rank), effect, outcome.
function factRows(state, config, summary, offer, party, width) {
  const rows = [sectionRule('MISSION', width)];
  const label = (name, parts) => {
    const room = Math.max(1, width - 12);
    const text = parts.map((part) => part.text).join('');
    if (text.length <= room) return rows.push([seg(name.padEnd(12), 'menu_muted'), ...parts]);
    const key = parts.length === 1 ? parts[0].key : null;
    wrapLine(text, room).forEach((line, index) => rows.push([seg((index ? '' : name).padEnd(12), 'menu_muted'), seg(line, key)]));
    return rows.length;
  };
  const where = offer.destination && offer.destination.depth
    ? `Underrealm depth ${offer.destination.depth}, the floor where the crew works`
    : `${offer.place}, ${offer.destination ? offer.destination.steps : '?'} steps from V${offer.destination ? offer.destination.villageId : '?'}`;
  label('Destination', [seg(where, 'menu_value')]);
  label('Party', [seg(party ? `${party.size} dwarves` : `${offer.sizeMin}-${offer.sizeMax} dwarves`, 'menu_value'), seg(' · idle adults, no guards or elders', 'menu_muted')]);
  const points = party && Number.isFinite(Number(party.points)) ? Number(party.points) : Number(offer.points);
  const next = summary.nextRank;
  const toNext = next ? Math.max(1, next.points - summary.points) : 0;
  label('Reward', [
    seg(`${party ? '+' : 'up to +'}${points} pts`, 'temple_of_ancestors'),
    seg(party ? ` rated on the ${party.size} who left` : ' rated on the party that leaves', 'menu_muted'),
    seg(offer.repeat ? ' · halved, known ground' : '', 'menu_muted'),
    seg(next ? ` · ${Math.min(100, Math.round((points / toNext) * 100))}% to ${next.label}` : '', 'menu_muted'),
  ]);
  const effect = effectPhrase(config, offer.type, true);
  if (effect) label('Effect', [seg(effect, 'armory')]);
  label('Outcome', [seg(missionOf(config, offer.type).outcome || 'Route knowledge.', 'menu_muted')]);
  return rows;
}

// The party roster: name, caste, life stage and the dwarf's best line of work; for an offer, who may go.
function rosterRows(state, config, item, offer, party, width) {
  if (!party) {
    const text = `${offer.sizeMin} to ${offer.sizeMax} idle able adults, chosen at departure; guards, providers and elders stay home.`;
    return [sectionRule('WHO GOES', width), ...wrapLine(text, Math.max(1, width)).map((line) => [seg(line, 'menu_muted')])];
  }
  const ids = new Set(party.memberIds);
  const alive = (state.dwarves || []).filter((dwarf) => ids.has(dwarf.id));
  const lost = party.memberIds.length - alive.length;
  const rows = [sectionRule('PARTY', width, `(${alive.length}${lost > 0 ? `, ${lost} lost` : ''})`)];
  const nameWidth = clamp(width - 34, 12, 28);
  for (const dwarf of alive) {
    const name = resolveDwarfIdentity(dwarf, state, config).displayName;
    const skill = bestSkill(dwarf);
    rows.push([
      seg('☻ ', 'guild_rune_glow'), seg(cut(name, nameWidth).padEnd(nameWidth), 'menu_value'),
      seg(` ${String(dwarf.caste || '-').padEnd(9)}`, 'menu_muted'), seg(` ${String(dwarf.lifeStage || '').padEnd(6)}`, 'menu_muted'),
      seg(` ${(skill ? skill.line : '').padEnd(9)} `, 'menu_muted'), ...(skill ? shareBar(skill.value, 5, 'armory') : []),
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
