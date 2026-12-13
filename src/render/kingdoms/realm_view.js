'use strict';

// The Seven Kingdoms reborn on screen (LIFE_SIM.md 5.8): the six neighbours as banners on the World map (1B), the
// realm's council hall (`c`: this round's moves with the rules' pick, the neighbours as cards and one neighbour's
// page, the dealings) and the envoy a neighbour sends to the realm (2A). Read-only on the world but for the moves
// the launch loop applies; theme colour keys only; pure, never `Math.random`.

const { t } = require('../../i18n');
const { GOODS } = require('../../modes/kingdoms/market');
const { activePact, relation } = require('../../modes/kingdoms/diplomacy');
const { holdPopulation, holdReserveFacts, holdStocks, holdVitals, isHoldActive } = require('../../modes/kingdoms/hold');
const { liveEnvoys, playerState, realmCandidates, realmId } = require('../../modes/kingdoms/realm_diplomacy');
const { roundFrame } = require('../../modes/kingdoms/foreign_council');
const { sparkline } = require('../../telemetry/report_dashboard');
const { marketChronicle } = require('./market_panel');
const {
  badge, bar, besideRows, bodyHeight, card, gridRows, panelRect, rowLength, rule, seg, wrapRows,
} = require('./panel_kit');

const COUNCIL_TABS = ['moves', 'neighbours', 'chronicle'];
const LAND = [['farmland', 'menu_bar_food'], ['water', 'menu_bar_water'], ['forest', 'report_good'], ['rock', 'menu_bar_stone']];

// A small town in its hold's colour, for the envoy and a neighbour's page.
const TOWN = [
  '        ▲     ▄     ▲        ',
  '       ███  ▄███▄  ███       ',
  '   ⌂ ⌂ ███▀▀██∩██▀▀███ ⌂ ⌂   ',
  ' ⌂⌂⌂⌂▐████  ██∩██  ████▌⌂⌂⌂⌂ ',
  '═════════════════════════════',
];

function settingsOf(config) {
  return config.display?.kingdoms_realm || {};
}

// What the views need: labels, the realm, names and hold indexes, a neighbour's character look and its trust.
function realmContext(world, config) {
  const label = (key, vars) => t(config, `menu.kingdoms.realm.${key}`, vars || null);
  const goodName = (good) => t(config, `menu.kingdoms.goods.${good}`);
  const index = Object.fromEntries(world.kingdoms.map(({ id }, position) => [id, position]));
  const names = Object.fromEntries(world.kingdoms.map(({ id, name }) => [id, name]));
  const realm = world.kingdoms[0];
  const looks = settingsOf(config).characters || {};
  const character = (kingdom) => {
    const id = kingdom?.neighbour?.character;
    const look = looks[id] || {};
    return { id, icon: look.icon || '·', key: look.color || 'menu_text', name: id ? label(`character_${id}`) : '',
      line: id ? label(`character_${id}_line`) : '' };
  };
  const diplomacy = world.market?.diplomacy || null;
  const trust = (kingdom) => {
    const entry = diplomacy && relation(diplomacy, realm.id, kingdom.id);
    return entry ? entry.trust / Math.max(1, diplomacy.settings.maxTrust) : 0;
  };
  const trustKey = (value) => (value >= 0.6 ? 'report_good' : value >= 0.45 ? 'report_watch' : 'report_bad');
  const hold = (id, width = 0) => badge(index[id], names[id], width);
  const lots = (item) => (item?.good ? [seg(`${item.lots} `, 'menu_value'), seg(goodName(item.good), `menu_bar_${item.good}`)] : []);
  return { world, config, label, goodName, index, names, realm, character, diplomacy, trust, trustKey, hold, lots };
}

const percent = (ratio) => `${Math.round(ratio * 100)}%`;

// One good of a hold's stores: food and water as months in store (a full bar a year), wood and stone against the
// stock it aims for (a full bar twice that), with the figure after the bar.
function storeBar(ctx, kingdom, good, barWidth, nameWidth = 8) {
  const vitals = holdVitals(kingdom) || {};
  const stock = Number(holdStocks(kingdom)[good]) || 0;
  const target = Math.max(1, Number(kingdom.summary?.targets?.[good] ?? holdTargets(kingdom, good)) || 1);
  const vital = good === 'food' || good === 'water';
  const count = vital ? months(vitals[`${good}Months`]) : null;
  const ratio = vital ? (count ?? 0) / 12 : stock / (2 * target);
  const low = vital ? (count ?? 0) < 3 : stock < target * 0.25;
  const figure = vital ? (count === null ? '—' : ctx.label('months', { count })) : String(Math.floor(stock));
  return [seg(ctx.goodName(good).padEnd(nameWidth), 'menu_muted'), ...bar(barWidth, ratio, low ? 'report_bad' : `menu_bar_${good}`),
    seg(` ${figure}`, low ? 'report_bad' : 'menu_muted')];
}

// The stock target of a hold that keeps no summary (the realm's colony), from its reserve facts.
function holdTargets(kingdom, good) {
  return holdReserveFacts(kingdom, good)?.target || 1;
}
const months = (value) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : null);

// A hold's population trend as segments (the samples the loop keeps), or nothing without samples.
function trend(history, kingdom, index, width) {
  const samples = history?.[kingdom.id] || [];
  if (samples.length < 2) return [];
  return sparkline(samples, width, null, null, `hold_${index + 1}`).map(({ text, colorKey }) => seg(text, colorKey));
}

// The banner of one neighbour on the World map: its people and trend, character and trust, food in store and a
// pact in force.
function bannerRows(ctx, kingdom, index, width, history) {
  const { label } = ctx;
  if (!isHoldActive(kingdom)) return [[seg(label('fallen'), 'menu_muted')]];
  const look = ctx.character(kingdom);
  const trust = ctx.trust(kingdom);
  const food = months(holdVitals(kingdom)?.foodMonths);
  const head = [seg(`☻ ${label('dwarves', { count: holdPopulation(kingdom) })}  `, 'menu_value')];
  const rows = [
    [...head, ...trend(history, kingdom, index, Math.max(4, width - 4 - rowLength(head)))],
    [seg(`${look.icon} ${look.name}`, look.key), seg(`  ${label('trust')} `, 'menu_muted'), seg(percent(trust), ctx.trustKey(trust))],
  ];
  if (food !== null) {
    const ratio = Math.min(1, food / 12);
    rows.push([seg(`${label('food')} `, 'menu_muted'), ...bar(10, ratio, food < 3 ? 'report_bad' : 'menu_bar_food'),
      seg(` ${label('months', { count: food })}`, 'menu_muted')]);
  }
  if (ctx.diplomacy && activePact(ctx.diplomacy, ctx.realm.id, kingdom.id)) rows.push([seg(`⚑ ${label('pact_in_force')}`, 'menu_heading')]);
  return rows;
}

// Paint rows of segments into map cells from (x, y), at most `width` cells; cells are strings of the map.
function blit(cells, x, y, rows, width, paint) {
  rows.forEach((row, dy) => {
    const target = cells[y + dy];
    if (!target) return;
    let column = x;
    for (const part of row) {
      for (const char of Array.from(part.text)) {
        if (column >= x + width || column >= target.length) break;
        if (column >= 0) target[column] = paint(char, part.key, part.bg);
        column += 1;
      }
    }
  });
}

// Draw the neighbours' banners on the World map's cells (`screenX`, `screenY` from atlas cells, null for a site out
// of view, whose banner is not drawn), the selected one with a double gold border and drawn last. Returns where each
// banner was drawn ({ index, x, y, width, height }).
function drawBanners(cells, world, config, paint, screenX, screenY, selected, history) {
  const placed = [];
  if (!cells.length) return placed;
  const ctx = realmContext(world, config);
  const height = cells.length;
  const mapWidth = cells[0].length;
  const width = Math.max(18, Math.min(Number(settingsOf(config).banner_width) || 30, Math.floor(mapWidth / 3)));
  const order = world.kingdoms.map((kingdom, index) => index).filter((index) => index > 0)
    .sort((a, b) => Number(a === selected) - Number(b === selected));
  for (const index of order) {
    const kingdom = world.kingdoms[index];
    const site = world.plan.sites[index]?.location;
    if (!site) continue;
    const sx = screenX(site.x);
    const sy = screenY(site.y);
    if (sx === null || sy === null) continue;
    const drawn = card(badge(index, kingdom.name), bannerRows(ctx, kingdom, index, width, history), width,
      { selected: index === selected, borderKey: index === selected ? null : `hold_${index + 1}` });
    const x = Math.max(0, Math.min(mapWidth - width, sx - Math.floor(width / 2)));
    const y = Math.max(0, Math.min(height - drawn.length, sy - 2));
    blit(cells, x, y, drawn, width, paint);
    placed.push({ index, x, y, width, height: drawn.length });
  }
  return placed;
}

// --- the council hall -----------------------------------------------------------------------------------------

// What a candidate does, in words: the move, its terms and the partner's character.
function moveText(ctx, candidate) {
  const { label, names, world } = ctx;
  const partner = candidate.targetId !== undefined ? names[candidate.targetId] : '';
  switch (candidate.action) {
    case 'proposeTrade':
      return { what: label('move_propose_trade', { name: partner }),
        terms: candidate.give ? [...ctx.lots(candidate.give), seg(' → ', 'menu_muted'), ...ctx.lots(candidate.want)] : [] };
    case 'acceptTrade': {
      const offer = world.market.offers.find(({ id }) => id === candidate.offerId);
      return { what: label('move_accept_trade', { name: partner }),
        terms: offer ? [...ctx.lots(offer.want), seg(' → ', 'menu_muted'), ...ctx.lots(offer.give)] : [] };
    }
    case 'proposePact': return { what: label('move_propose_pact', { name: partner }),
      terms: [seg(`${label('trust')} ${percent(ctx.trust(world.kingdoms[ctx.index[candidate.targetId]]))}`, 'menu_value')] };
    case 'acceptPact': return { what: label('move_accept_pact', { name: partner }), terms: [] };
    case 'acceptAid': return { what: label('move_send_aid', { name: partner }), terms: ctx.lots(candidate) };
    case 'requestAid': return { what: label('move_ask_aid', { name: partner }), terms: ctx.lots(candidate) };
    case 'contestRoute': {
      const route = world.market.routes.find(({ id }) => id === candidate.routeId);
      const state = ctx.diplomacy?.routes[candidate.routeId];
      return { what: label('move_contest', { route: route ? route.endpoints.map((id) => names[id]).join(' ↔ ') : '' }),
        terms: state ? [seg(label('tension', { value: state.tension, threshold: ctx.diplomacy.settings.tensionThreshold }), 'report_watch')] : [] };
    }
    default: return { what: label('move_wait'), terms: [] };
  }
}

// The pick a candidate stands for (what realm_diplomacy matches at the next round).
function pickOf(candidate) {
  const pick = { action: candidate.action };
  // The ids the next round matches, and the terms shown with the pick.
  for (const key of ['targetId', 'offerId', 'pactOfferId', 'requestId', 'routeId', 'give', 'want', 'good', 'lots']) {
    if (candidate[key] !== undefined && candidate[key] !== null) pick[key] = candidate[key];
  }
  return pick;
}

function samePick(a, b) {
  return Boolean(a && b) && ['action', 'targetId', 'offerId', 'pactOfferId', 'requestId', 'routeId'].every((key) => a[key] === b[key]);
}

// The realm's moves as they stand now: every valid candidate but waiting, then waiting, each with its pick and
// whether the rules would play it.
function realmMoves(world) {
  if (!world.realm || !world.market?.diplomacy) return [];
  const { candidates, rules } = realmCandidates(world, roundFrame(world));
  const moves = candidates.map((candidate, slot) => ({ candidate, slot, rules: slot === rules }))
    .filter(({ candidate, slot }) => candidate.valid && slot !== 0);
  moves.push({ candidate: candidates[0], slot: 0, rules: rules === 0 });
  return moves.map((move) => ({ ...move, pick: pickOf(move.candidate) }));
}

function moveRows(ctx, width, cursor) {
  const moves = realmMoves(ctx.world);
  const pick = playerState(ctx.world)?.pick || null;
  const whatWidth = Math.max(16, Math.min(46, Math.floor(width * 0.42)));
  const rows = [];
  let cursorRow = 0;
  moves.forEach((move, index) => {
    const { what, terms } = moveText(ctx, move.candidate);
    const target = move.candidate.targetId !== undefined ? ctx.world.kingdoms[ctx.index[move.candidate.targetId]] : null;
    const look = target ? ctx.character(target) : null;
    const selected = index === cursor;
    const bg = selected ? 'menu_selected_background' : null;
    const chosen = samePick(move.pick, pick);
    if (selected) cursorRow = rows.length;
    const whatText = Array.from(what).length > whatWidth ? `${Array.from(what).slice(0, whatWidth - 1).join('')}…` : what.padEnd(whatWidth);
    rows.push([
      selected ? seg(' ▶ ', 'menu_selected', bg) : seg('   '),
      seg(move.rules ? '★ ' : '  ', 'menu_heading', bg),
      seg(chosen ? '✓ ' : '  ', 'report_good', bg),
      seg(whatText, selected ? 'menu_selected' : 'menu_text', bg),
      seg('  '),
      ...terms,
      ...(look ? [seg('   '), seg(`${look.icon} ${look.name}`, look.key)] : []),
    ]);
  });
  rows.push([], ...wrapRows(ctx.label('moves_footer'), width, 'menu_muted'));
  return { rows, cursorRow, count: moves.length };
}

// The realm's stores in the header: food and water in months, wood and stone in store.
function storeRow(ctx) {
  const { label, realm } = ctx;
  const vitals = holdVitals(realm) || {};
  const stocks = holdStocks(realm);
  const status = (value) => (value === null ? 'menu_muted' : value < 3 ? 'report_bad' : value < 6 ? 'report_watch' : 'report_good');
  const food = months(vitals.foodMonths);
  const water = months(vitals.waterMonths);
  return [
    seg(`${label('stores')} `, 'menu_muted'),
    seg(`${ctx.goodName('food')} ${food === null ? '—' : label('months', { count: food })}`, status(food)), seg('  '),
    seg(`${ctx.goodName('water')} ${water === null ? '—' : label('months', { count: water })}`, status(water)), seg('  '),
    seg(`${ctx.goodName('wood')} ${Math.floor(stocks.wood || 0)}`, 'menu_value'), seg('  '),
    seg(`${ctx.goodName('stone')} ${Math.floor(stocks.stone || 0)}`, 'menu_value'),
  ];
}

function roundRow(ctx) {
  const { world, label } = ctx;
  const every = world.market.settings.roundTicks;
  const left = every - (world.tick % every);
  const state = playerState(world);
  const pick = state?.pick;
  const mine = pick ? moveText(ctx, pick).what : label('no_pick');
  const last = state?.last;
  const row = [seg(label('round', { round: Math.floor(world.tick / every) + 1 }), 'menu_heading'),
    seg(`  ${label('next_round', { ticks: left })}  `, 'menu_muted'), seg(`${label('your_move')} `, 'menu_muted'),
    seg(mine, pick ? 'menu_value' : 'report_watch')];
  if (last) {
    row.push(seg(`  ·  ${label('last_move', { by: label(`by_${last.by}`) })} `, 'menu_muted'),
      seg(moveText(ctx, last).what, 'menu_text'), seg(` (${label(`outcome_${last.outcome}`)})`, last.outcome === 'done' ? 'report_good' : 'menu_muted'));
  }
  return row;
}

// The rows of one neighbour's card (3A).
function neighbourCardRows(ctx, kingdom, index, width, history) {
  const { label } = ctx;
  const look = ctx.character(kingdom);
  const inner = Math.max(8, width - 4);
  const rows = [[seg(`${look.icon} ${look.name}`, look.key)], ...wrapRows(look.line, inner, 'menu_muted'), []];
  const head = [seg('☻ ', 'menu_bar_population'), seg(`${label('dwarves', { count: holdPopulation(kingdom) })}  `, 'menu_value')];
  rows.push([...head, ...trend(history, kingdom, index, Math.max(4, inner - rowLength(head)))]);
  const barWidth = Math.max(4, Math.min(16, inner - 19));
  for (const good of GOODS) rows.push(storeBar(ctx, kingdom, good, barWidth));
  rows.push([]);
  const trust = ctx.trust(kingdom);
  rows.push([seg(`${label('trust')} `, 'menu_muted'), ...bar(barWidth, trust, ctx.trustKey(trust)), seg(` ${percent(trust)}`, ctx.trustKey(trust))]);
  const pact = ctx.diplomacy && activePact(ctx.diplomacy, ctx.realm.id, kingdom.id);
  rows.push(pact ? [seg('⚑ ', 'menu_heading'), seg(label('pact_until', { tick: pact.endTick }), 'menu_value')]
    : [seg(label('no_pact'), 'menu_muted')]);
  const entry = ctx.diplomacy && relation(ctx.diplomacy, ctx.realm.id, kingdom.id);
  rows.push([seg(label('deliveries', { count: entry ? entry.deliveries : 0 }), 'menu_muted')]);
  if (!isHoldActive(kingdom)) rows.push([seg(label('fallen'), 'report_bad')]);
  return rows;
}

function neighboursTab(ctx, width, view) {
  const list = ctx.world.kingdoms.map((kingdom, index) => ({ kingdom, index })).filter(({ index }) => index > 0);
  const selected = Math.max(0, Math.min(list.length - 1, view.cursor || 0));
  const minWidth = Number(settingsOf(ctx.config).card_min_width) || 40;
  const grid = gridRows(list, width, minWidth, ({ kingdom, index }, cardWidth, at) => card(badge(index, kingdom.name),
    neighbourCardRows(ctx, kingdom, index, cardWidth, view.history), cardWidth, { selected: at === selected }), { rowGap: 1 });
  return { rows: grid.rows, cursorRow: grid.starts[selected] || 0, count: list.length, columns: grid.columns };
}

// How a character plays, from its priorities: the first three in words.
function playsLine(ctx, kingdom) {
  const id = kingdom.neighbour?.character;
  const rule = ctx.world.realm?.config?.kingdoms?.realm?.characters?.[id];
  if (!rule) return '';
  const first = rule.order.slice(0, 3).map((priority) => ctx.label(`priority_${priority}`)).join(', ');
  return ctx.label('plays', { first });
}

// One neighbour's page (3B): its town and land on the left, character, trust, stores and dealings on the right.
function neighbourPage(ctx, width, view) {
  const { label, world } = ctx;
  const index = Math.max(1, Math.min(world.kingdoms.length - 1, view.page));
  const kingdom = world.kingdoms[index];
  const key = `hold_${index + 1}`;
  const look = ctx.character(kingdom);
  const leftWidth = Math.max(24, Math.min(40, Math.floor(width * 0.34)));
  const rightWidth = Math.max(20, width - leftWidth - 4);
  const bars = kingdom.neighbour?.bars || {};
  const left = [
    ...TOWN.map((line) => [seg(Array.from(line).slice(0, leftWidth).join(''), key)]),
    [],
    rule(label('their_land'), leftWidth),
    ...LAND.map(([id, barKey]) => [seg(t(ctx.config, `menu.kingdoms.quality_${id}`).padEnd(12), 'menu_muted'),
      ...bar(Math.max(4, leftWidth - 18), bars[id] || 0, barKey), seg(` ${percent(Math.min(1, bars[id] || 0))}`, 'menu_muted')]),
    [],
    rule(label('people'), leftWidth),
    [seg('☻ ', 'menu_bar_population'), seg(label('dwarves', { count: holdPopulation(kingdom) }), 'menu_value')],
    trend(view.history, kingdom, index, leftWidth),
    ...wrapRows(label('grows_to', { count: kingdom.neighbour?.capacity || 0 }), leftWidth, 'menu_muted'),
  ];
  const trust = ctx.trust(kingdom);
  const entry = ctx.diplomacy && relation(ctx.diplomacy, ctx.realm.id, kingdom.id);
  const pact = ctx.diplomacy && activePact(ctx.diplomacy, ctx.realm.id, kingdom.id);
  const half = Math.max(4, Math.min(30, Math.floor((rightWidth - 40) / 2)));
  const stock = (good) => {
    const row = storeBar(ctx, kingdom, good, half);
    return [...row, seg(' '.repeat(Math.max(0, 8 + half + 10 - rowLength(row))))];
  };
  const dealings = marketChronicle(world, ctx.config, (event) => dealing(event) && involves(event, ctx.realm.id) && involves(event, kingdom.id));
  const right = [
    [seg(`${look.icon} ${look.name}`, look.key), seg('  ·  ', 'menu_muted'), seg(look.line, 'menu_text')],
    ...wrapRows(playsLine(ctx, kingdom), rightWidth, 'menu_muted'),
    [],
    rule(label('with_realm', { name: ctx.realm.name }), rightWidth),
    [seg(`${label('trust')} `, 'menu_muted'), ...bar(Math.max(4, Math.min(30, rightWidth - 16)), trust, ctx.trustKey(trust)),
      seg(` ${percent(trust)}`, ctx.trustKey(trust))],
    [seg(pact ? label('pact_until', { tick: pact.endTick }) : label('no_pact'), pact ? 'menu_heading' : 'menu_muted'),
      seg(`  ·  ${label('deliveries', { count: entry ? entry.deliveries : 0 })}`, 'menu_muted')],
    [],
    rule(label('their_stores'), rightWidth),
    [...stock('food'), seg('  '), ...stock('water')],
    [...stock('wood'), seg('  '), ...stock('stone')],
    [],
    rule(label('dealings'), rightWidth),
    ...(dealings.length ? dealings.slice(0, 12) : [[seg(label('no_dealings'), 'menu_muted')]]),
  ];
  return { rows: besideRows([left, right], [leftWidth, rightWidth], 4), cursorRow: 0, count: 0 };
}

// Whether a market or diplomatic event involves a hold.
function involves(event, id) {
  return ['senderId', 'receiverId', 'proposerId', 'partnerId', 'requesterId', 'donorId', 'contesterId', 'breakerId']
    .some((key) => event[key] === id) || (event.members || []).includes(id) || Boolean(event.losses && id in event.losses);
}

// The events worth telling among the dealings: offers that lapsed or were withdrawn are left out.
function dealing(event) {
  return event.type !== 'expired' && event.type !== 'withdrawn';
}

function chronicleTab(ctx) {
  const rows = marketChronicle(ctx.world, ctx.config, (event) => dealing(event) && involves(event, ctx.realm.id));
  return { rows: rows.length ? rows : [[seg(ctx.label('no_dealings'), 'menu_muted')]], cursorRow: 0, count: 0 };
}

// The council hall's panel on a map `width` x `height`: { title, tabs, selectedTab, header, body, scroll } with the
// body scrolled to keep the cursor in view; `view.council` = { tab, cursor, page }.
function buildCouncilPanel(world, config, width, view, height) {
  const ctx = realmContext(world, config);
  const council = view.council || {};
  const tab = ((council.tab || 0) % COUNCIL_TABS.length + COUNCIL_TABS.length) % COUNCIL_TABS.length;
  const pageOpen = COUNCIL_TABS[tab] === 'neighbours' && Number.isInteger(council.page);
  const local = { ...council, history: view.history };
  const built = COUNCIL_TABS[tab] === 'moves' ? moveRows(ctx, width, council.cursor || 0)
    : COUNCIL_TABS[tab] === 'neighbours' ? (pageOpen ? neighbourPage(ctx, width, local) : neighboursTab(ctx, width, local))
      : chronicleTab(ctx);
  const header = [roundRow(ctx), storeRow(ctx)];
  if (pageOpen) header.push([...badge(council.page, world.kingdoms[council.page]?.name || ''), seg(`   ${ctx.label('page_hint')}`, 'menu_muted')]);
  const panel = {
    title: pageOpen ? ctx.label('page_title', { name: world.kingdoms[council.page]?.name || '' }) : ctx.label('title', { name: ctx.realm.name }),
    tabs: COUNCIL_TABS.map((id) => ctx.label(`tab_${id}`)),
    selectedTab: tab,
    header,
    body: built.rows,
  };
  const room = bodyHeight(panelRect(width + 6, height).height, panel);
  panel.scroll = Math.max(0, Math.min(built.rows.length - room, built.cursorRow - Math.floor(room / 3)));
  return panel;
}

// How many items the council's open tab lists and how many per row, for the launch loop's cursor.
function councilItems(world, config, view, width) {
  const council = view.council || {};
  const tab = COUNCIL_TABS[((council.tab || 0) % COUNCIL_TABS.length + COUNCIL_TABS.length) % COUNCIL_TABS.length];
  if (tab === 'moves') return { count: realmMoves(world).length, columns: 1 };
  if (tab === 'neighbours' && !Number.isInteger(council.page)) {
    const built = neighboursTab(realmContext(world, config), width, { cursor: 0 });
    return { count: built.count, columns: built.columns };
  }
  return { count: 0, columns: 1 };
}

// --- the envoy -------------------------------------------------------------------------------------------------

// Whether the rules would take the envoy's proposal up at the next round.
function councilWouldAccept(world, envoy) {
  return realmMoves(world).some(({ rules, candidate }) => rules && ((envoy.kind === 'trade' && candidate.offerId === envoy.offerId)
    || (envoy.kind === 'pact' && candidate.pactOfferId === envoy.pactOfferId)
    || (envoy.kind === 'aid' && candidate.action === 'acceptAid' && candidate.requestId === envoy.requestId)));
}

// The first envoy's card (2A), `width` wide: who sends it, what it proposes, the realm's stores and trust, the
// answers with the council's, and the time left (`remaining` of `total` ms). Returns rows of segments.
function envoyCard(world, config, width, remaining, total) {
  const envoy = liveEnvoys(world)[0];
  if (!envoy) return null;
  const ctx = realmContext(world, config);
  const { label } = ctx;
  const sender = world.kingdoms[ctx.index[envoy.fromId]];
  const index = ctx.index[envoy.fromId];
  const key = `hold_${index + 1}`;
  const look = ctx.character(sender);
  const inner = Math.max(10, width - 4);
  const art = TOWN.map((line) => [seg(`${' '.repeat(Math.max(0, Math.floor((inner - Array.from(line).length) / 2)))}${line}`, key)]);
  const proposal = envoy.kind === 'trade'
    ? [seg('«', 'menu_value'), seg(`${label('envoy_trade')} `, 'menu_value'), ...ctx.lots(envoy.give), seg(` ${label('for')} `, 'menu_value'), ...ctx.lots(envoy.want), seg('»', 'menu_value')]
    : envoy.kind === 'pact' ? [seg(`«${label('envoy_pact')}»`, 'menu_value')]
      : [seg('«', 'menu_value'), seg(`${label('envoy_aid')} `, 'menu_value'), ...ctx.lots(envoy), seg('»', 'menu_value')];
  const trust = ctx.trust(sender);
  const accept = councilWouldAccept(world, envoy);
  const choice = (cap, text, star) => [seg(` ${cap} `, 'menu_key', 'menu_key_background'), seg(` ${text}`, 'menu_text'),
    ...(star ? [seg(`   ★ ${label('council_would')}`, 'menu_heading')] : [])];
  const seconds = Math.max(0, Math.ceil(remaining / 1000));
  const rows = [
    [seg(`${look.icon} ${look.name}`, look.key), seg(` · ${look.line}`, 'menu_muted')],
    [],
    ...art,
    [],
    [seg(sender.name, key), seg(` ${label('envoy_sends')}`, 'menu_text')],
    ...wrapRowsSegments(proposal, inner),
    [],
    storeRow(ctx),
    [seg(`${label('trust_with', { name: sender.name })} `, 'menu_muted'), ...bar(14, trust, ctx.trustKey(trust)), seg(` ${percent(trust)}`, ctx.trustKey(trust))],
    [],
    [seg('─'.repeat(inner), 'menu_divider')],
    choice('A', label(`answer_accept_${envoy.kind}`), accept),
    choice('R', label('answer_refuse'), !accept),
    choice('D', label('answer_council'), false),
    [],
    [seg(`${label('envoy_wait', { seconds })} `, 'menu_muted'), ...bar(16, total > 0 ? remaining / total : 0, 'menu_heading')],
  ];
  const queued = liveEnvoys(world).length - 1;
  if (queued > 0) rows.push([seg(label('envoys_waiting', { count: queued }), 'menu_muted')]);
  return card([seg(` ◆ ${label('envoy_from')} `, 'menu_heading'), seg(sender.name, key), seg(' ◆ ', 'menu_heading')], rows, width, { selected: true });
}

// A row of segments cut into rows of `width` (at segment edges; a segment longer than the width stays whole).
function wrapRowsSegments(row, width) {
  const rows = [[]];
  let used = 0;
  for (const part of row) {
    const size = Array.from(part.text).length;
    if (used && used + size > width) { rows.push([]); used = 0; }
    rows[rows.length - 1].push(part);
    used += size;
  }
  return rows;
}

// Draw the envoy's card in the middle of the cells (rows of map cells, `paint` a cell painter), or nothing.
function drawEnvoy(cells, world, config, paint, envoyView) {
  if (!cells.length || !envoyView) return false;
  const width = Math.min(Number(settingsOf(config).envoy_width) || 74, cells[0].length - 2);
  if (width < 30) return false;
  const rows = envoyCard(world, config, width, envoyView.remaining, envoyView.total);
  if (!rows) return false;
  const x = Math.floor((cells[0].length - width) / 2);
  const y = Math.max(0, Math.floor((cells.length - rows.length) / 2));
  blit(cells, x, y, rows.map((row) => [...row, seg(' '.repeat(width))]), width, paint);
  return true;
}

// The pick the council hall's cursor stands on, for Enter, and whether it is already the player's pick; null
// when the cursor is on nothing.
function movePickAt(world, cursor) {
  const move = realmMoves(world)[cursor];
  return move ? { pick: move.pick, chosen: samePick(move.pick, playerState(world)?.pick || null) } : null;
}

module.exports = {
  COUNCIL_TABS, buildCouncilPanel, councilItems, drawBanners, drawEnvoy, envoyCard, involves, movePickAt, realmMoves,
  realmId,
};
