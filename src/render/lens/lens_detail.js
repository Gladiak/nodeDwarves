'use strict';

// The lens detail view ([d]): the panel grows to the map's height and shows one element of the cursor's tile in
// full; Tab and Shift+Tab walk through the tile's elements (its buildings, a building site, a resource node, camps,
// the merchant, wild herds, beasts, every dwarf there, the tile itself; below ground the floor and the tile).
// Read-only and RNG-free: it reads the state and draws text, nothing else.

const { STATUS_COLOR, STATUS_MARK } = require('../../telemetry/report_dashboard');
const { createDwarfIdentityCache } = require('../../identity/dwarf_identity');
const {
  VALUE, MUTED, BAD, row, seg, fact, heading, wrapRow, keepRows, fitRow, viewDepth, nodeAt, buildSite, nameList,
  structureInfo, nodeReasons, campsAt, campInfo, merchantInfo, herdInfo, dwarfInfo, tileInfo, floorInfo, dwarvesAt,
} = require('./lens_text');
const { wildHerdsView, herdsAtCell } = require('../map/wild_herds');

// The elements of the tile at (x, y), most telling first: [{ kind, id }].
function lensItems(state, x, y, depth = viewDepth(state), config) {
  if (depth > 0) return [{ kind: 'floor', id: String(depth) }, { kind: 'tile', id: 'tile' }];
  const items = [];
  const structures = (state.structures || []).filter((entry) => entry && entry.x === x && entry.y === y);
  for (const structure of structures) items.push({ kind: 'structure', id: structure.id });
  if (!structures.length && buildSite(state, x, y)) items.push({ kind: 'site', id: 'site' });
  const node = nodeAt(state, x, y);
  if (node && !structures.some((entry) => entry.type === 'well' || entry.type === 'mine')) items.push({ kind: 'node', id: node.id });
  for (const camp of campsAt(state, x, y)) items.push({ kind: 'camp', id: camp.id });
  const merchant = state.merchant;
  if (merchant && merchant.x === x && merchant.y === y && merchant.phase && merchant.phase !== 'away') items.push({ kind: 'merchant', id: 'merchant' });
  for (const herd of herdsAtCell(wildHerdsView(state, config), x, y)) items.push({ kind: 'herd', id: herd.id });
  if (((state.raid && state.raid.beasts) || []).some((beast) => beast && beast.x === x && beast.y === y)) items.push({ kind: 'beast', id: 'beast' });
  for (const dwarf of dwarvesAt(state, x, y)) items.push({ kind: 'dwarf', id: dwarf.id });
  items.push({ kind: 'tile', id: 'tile' });
  return items;
}

// An element's identity ("structure:house_3").
function itemKeyOf(item) {
  return `${item.kind}:${item.id}`;
}

// The index of the element the detail view shows: the lens's element when it is on the tile, else the first.
function itemIndex(lens, items) {
  const index = lens.itemKey ? items.findIndex((item) => itemKeyOf(item) === lens.itemKey) : -1;
  return Math.max(0, index);
}

// The element to open the detail view on: the dwarf followed, else the first element (null).
function startItem(lens) {
  return lens.followId ? `dwarf:${lens.followId}` : null;
}

// Show the next (dir 1) or previous (dir -1) element of the tile in the detail view.
function cycleDetailItem(lens, state, dir = 1, config) {
  if (!lens.open || !lens.detail) return false;
  const items = lensItems(state, lens.x, lens.y, undefined, config);
  const next = (itemIndex(lens, items) + (dir < 0 ? -1 : 1) + items.length) % items.length;
  lens.itemKey = itemKeyOf(items[next]);
  return true;
}

// The dwarf the detail view shows, if it shows one (for Enter: the dwarf sheet).
function detailDwarfId(lens, state, config) {
  const items = lensItems(state, lens.x, lens.y, undefined, config);
  const item = items[itemIndex(lens, items)];
  return item && item.kind === 'dwarf' ? item.id : null;
}

// One element's name and its card: a head row, the labelled details and the reasons behind a problem.
function itemCard(item, state, config, lens, tr, cache) {
  const depth = viewDepth(state);
  const { x, y } = lens;
  if (item.kind === 'structure') {
    const structure = (state.structures || []).find((entry) => entry && entry.id === item.id);
    if (structure) {
      const info = structureInfo(structure, state, config, tr);
      const reasons = [...info.reasons, ...((structure.type === 'well' || structure.type === 'mine') ? nodeReasons(nodeAt(state, x, y), config, tr) : [])];
      const name = tr(`lens.structures.${structure.type}`, null, structure.type);
      const rows = [row([seg(name, VALUE)], 0)];
      if (info.facts.length) rows.push(row([seg(info.facts.join(' · '))], 1));
      // What the building is for, in one sentence.
      rows.push(row([seg(tr(`lens.about.${structure.type}`, null, ''), MUTED)], 3));
      return { name, rows, details: info.details, reasons };
    }
  }
  if (item.kind === 'site') {
    const site = buildSite(state, x, y);
    if (site) {
      const what = site.structure ? tr(`lens.structures.${site.structure}`, null, site.structure).toLowerCase() : '';
      const name = tr('lens.here.site', { structure: what });
      return { name, rows: [row([seg(name, VALUE)], 0), row([seg(tr('lens.here.workers', { count: site.workers }))], 1)],
        details: [[tr('lens.detail.builders'), nameList(site.builders, state, config, 6)]], reasons: [] };
    }
  }
  if (item.kind === 'node') {
    const node = nodeAt(state, x, y);
    if (node) {
      const name = tr(`lens.resources.${node.id}`, null, node.id);
      return { name, rows: [row([seg(name, VALUE), seg(` ${tr('lens.here.node_left', { remaining: Math.round(Math.max(0, node.remaining)), capacity: Math.round(node.capacity) })}`, MUTED)], 0)],
        details: [], reasons: nodeReasons(node, config, tr) };
    }
  }
  if (item.kind === 'camp') {
    const camp = ((state.externalCamps && state.externalCamps.camps) || []).find((entry) => entry && entry.id === item.id);
    if (camp) {
      const info = campInfo(camp, state, tr);
      const name = String(camp.factionLabel || camp.factionId || '');
      return { name, rows: [row([seg(name, VALUE)], 0), row([seg(info.facts.join(' · '))], 1)], details: info.details, reasons: info.reasons };
    }
  }
  if (item.kind === 'merchant' && state.merchant) {
    const info = merchantInfo(state.merchant, tr);
    const name = tr('lens.here.merchant');
    return { name, rows: [row([seg(name, VALUE)], 0), row([seg(info.facts.join(' · '))], 1)], details: info.details, reasons: [] };
  }
  if (item.kind === 'herd') {
    const herd = wildHerdsView(state, config).find((entry) => entry.id === item.id);
    if (herd) {
      const info = herdInfo(herd, tr);
      const name = tr('lens.here.wild_herd');
      return { name, rows: [row([seg(name, VALUE)], 0), row([seg(info.facts.join(' · '))], 1)], details: info.details, reasons: [] };
    }
  }
  if (item.kind === 'beast') {
    const count = ((state.raid && state.raid.beasts) || []).filter((beast) => beast && beast.x === x && beast.y === y).length;
    const name = tr('lens.here.beast');
    return { name, rows: [row([seg(name, BAD), seg(` · ${count}`, MUTED)], 0)], details: [], reasons: [{ status: 'bad', text: tr('lens.why.beasts') }] };
  }
  if (item.kind === 'dwarf') {
    const dwarf = (state.dwarves || []).find((entry) => entry && entry.id === item.id);
    if (dwarf) {
      const info = dwarfInfo(dwarf, state, config, tr, cache);
      return { name: info.name, rows: [row(info.head, 0)], details: info.details, reasons: info.reasons };
    }
  }
  if (item.kind === 'floor') {
    const info = floorInfo(state, config, depth, tr);
    const name = tr('lens.tile.floor', { depth });
    return { name, rows: [row([seg(name, VALUE)], 0), row([seg(info.facts.join(' · '))], 1)], details: info.details, reasons: info.reasons };
  }
  const tile = tileInfo(state, config, x, y, depth, tr);
  return { name: tile.name, rows: tile.rows, details: tile.details, reasons: [] };
}

// The detail view's title parts: the element's name, its place in the list and the list's length.
function detailTitle(state, config, lens, tr) {
  const items = lensItems(state, lens.x, lens.y, undefined, config);
  const index = itemIndex(lens, items);
  const card = itemCard(items[index], state, config, lens, tr, createDwarfIdentityCache());
  const name = String(card.name || '');
  return { name: name.charAt(0).toLocaleUpperCase() + name.slice(1), index: index + 1, count: items.length };
}

// The detail view's content rows, fitted to `width` and at most `room` rows.
function buildDetailLines(state, config, lens, width, room, tr) {
  const items = lensItems(state, lens.x, lens.y, undefined, config);
  const index = itemIndex(lens, items);
  const card = itemCard(items[index], state, config, lens, tr, createDwarfIdentityCache());
  const rows = card.rows.filter((entry) => entry.text);
  if (card.details.length) {
    rows.push(heading(tr('lens.sections.details'), width, 1));
    const labelWidth = Math.min(Math.floor(width / 2.5), Math.max(...card.details.map(([label]) => String(label).length)));
    for (const [label, value, key] of card.details) rows.push(fact(label, value, key || VALUE, 2, labelWidth));
  }
  if (card.reasons.length) {
    rows.push(heading(tr('lens.sections.why'), width, 0));
    for (const reason of card.reasons) rows.push(row([seg(`${STATUS_MARK[reason.status]} `, STATUS_COLOR[reason.status]), seg(reason.text)], 0));
  }
  let also = [];
  if (items.length > 1) {
    // The other elements by name; many dwarves become a count.
    const rest = items.filter((_, position) => position !== index);
    const dwarves = rest.filter((item) => item.kind === 'dwarf');
    const named = (dwarves.length > 3 ? rest.filter((item) => item.kind !== 'dwarf') : rest)
      .map((item) => itemCard(item, state, config, lens, tr, createDwarfIdentityCache()).name);
    const others = dwarves.length > 3 ? [...named, tr('lens.detail.dwarves_count', { count: dwarves.length })] : named;
    also = [heading(tr('lens.sections.also_here'), width, 4), ...wrapRow(row([seg(others.join(', '), MUTED)], 4), width, 2)];
  }
  // The card first; the other elements of the tile only when they fit whole below it.
  const main = keepRows(rows.flatMap((entry) => wrapRow(entry, width)), room);
  if (main.length + also.length <= room) main.push(...also);
  return main.map((entry) => fitRow(entry, width));
}

module.exports = { lensItems, itemIndex, itemKeyOf, startItem, cycleDetailItem, detailDwarfId, detailTitle, buildDetailLines };
