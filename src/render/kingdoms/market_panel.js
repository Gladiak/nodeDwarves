'use strict';

// The World map market panel (M): five tabs over the dimmed map. Caravans: tiles with the market's totals,
// the caravans on the road as trip bars from hold to hold, the offers waiting with their time left and why
// they were made. Routes: every route's status, length, travel time and load bar. Goods: lots delivered per
// good with their flow, and the barter of every hold. Diplomacy (M5): the season's diplomatic tally, trust
// between every pair of holds, pacts in force and alliances, aid requests open and the roads under contest
// or truce. Chronicle: the market's and the diplomats' events, newest first, with icons and hold badges.
// Read-only and RNG-free.

const { t } = require('../../i18n');
const { GOODS, routeStatus, shipmentLegs, stockView, usedCapacity } = require('../../modes/kingdoms/market');
const { alliances } = require('../../modes/kingdoms/diplomacy');
const { badge, bar, gridRows, rowLength, rule, seg, tile } = require('./panel_kit');

const TABS = ['caravans', 'routes', 'goods', 'diplomacy', 'chronicle'];
const STATUS_GLYPH = { open: ['●', 'report_good'], blocked: ['■', 'report_bad'], closed: ['○', 'menu_muted'],
  unreachable: ['×', 'report_bad'], contested: ['▲', 'report_bad'] };
const EVENT_ICON = {
  offered: ['•', 'menu_value'], departed: ['►', 'menu_heading'], delivered: ['√', 'report_good'],
  expired: ['·', 'menu_muted'], withdrawn: ['·', 'menu_muted'], cancelled: ['!', 'report_bad'],
  blockade: ['■', 'report_bad'], reopened: ['○', 'report_good'],
  pact_offered: ['•', 'menu_value'], pact_signed: ['♦', 'report_good'], pact_expired: ['√', 'report_good'],
  pact_ended: ['·', 'menu_muted'], pact_lapsed: ['·', 'menu_muted'], pact_broken: ['!', 'report_bad'],
  aid_requested: ['?', 'report_watch'], aid_sent: ['►', 'menu_heading'], aid_delivered: ['√', 'report_good'],
  aid_lapsed: ['·', 'report_watch'], contest: ['▲', 'report_bad'], truce: ['=', 'report_watch'], calm: ['○', 'report_good'],
  blight: ['!', 'report_bad'],
};

// What the panel needs to draw: names, hold indexes, the label and good helpers.
function context(world, config) {
  const label = (key, vars) => t(config, `menu.kingdoms.trade.${key}`, vars || null);
  const index = Object.fromEntries(world.kingdoms.map(({ id }, position) => [id, position]));
  const names = Object.fromEntries(world.kingdoms.map(({ id, name }) => [id, name]));
  const nameWidth = Math.min(11, Math.max(4, ...world.kingdoms.map(({ name }) => Array.from(name).length)));
  const goodName = (good) => t(config, `menu.scenario.${good}`);
  const lowerGood = (good) => t(config, `menu.kingdoms.goods.${good}`);
  const hold = (id, width = nameWidth) => badge(index[id], names[id], width);
  const lots = ({ good, lots: count }) => [seg(`${count} `, 'menu_value'), seg(goodName(good), `menu_bar_${good}`)];
  // A barter's two legs, or an aid caravan's gift alone.
  const pair = (give, want) => (want ? [...lots(give), seg(' ↔ ', 'menu_muted'), ...lots(want)]
    : [seg(`${label('aid')} `, 'report_good'), ...lots(give)]);
  return { world, config, label, index, names, nameWidth, goodName, lowerGood, hold, lots, pair };
}

// The tiles row: delivered trades, caravans on the road, open routes, offers waiting.
function tiles(ctx, width) {
  const { world, label } = ctx;
  const { market } = world;
  const open = market.routes.filter((route) => routeStatus(world, route) === 'open').length;
  const moving = market.transit.reduce((sum, shipment) => sum + shipment.lots, 0);
  const items = [
    [label('tile_trades'), [seg(String(market.totals.trades))], [seg(label('tile_trades_detail'), 'menu_muted')]],
    [label('tile_transit'), [seg(String(market.transit.length))], [seg(label('tile_lots', { count: moving }), 'menu_muted')]],
    [label('tile_routes'), [seg(`${open}`), seg(`/${market.routes.length}`, 'menu_muted')],
      [seg(label('tile_open'), open < market.routes.length ? 'report_watch' : 'menu_muted')]],
    [label('tile_offers'), [seg(String(market.offers.length))], [seg(label('tile_waiting'), 'menu_muted')]],
  ];
  return gridRows(items, width, 15, ([name, value, detail], cardWidth) => tile(name, value, detail, cardWidth),
    { maxColumns: 4 }).rows;
}

// A trip bar from one hold to another: the stretch behind the caravan in the sender's colour, the caravan,
// the way still to go dotted; red when the caravan turned back.
function tripBar(width, ratio, senderIndex, turnedBack) {
  const inner = Math.max(3, width);
  const at = Math.max(0, Math.min(inner - 1, Math.round(Math.max(0, Math.min(1, ratio)) * (inner - 1))));
  const key = turnedBack ? 'report_bad' : `hold_${senderIndex + 1}`;
  return [seg('═'.repeat(at), key), seg('◆', turnedBack ? 'report_bad' : 'menu_heading'),
    seg('·'.repeat(inner - at - 1), 'menu_divider')];
}

// The caravans on the road, two rows each.
function caravanRows(ctx, width) {
  const { world, label, hold, index, pair, nameWidth } = ctx;
  if (!world.market.transit.length) return [[seg(label('no_transit'), 'menu_muted')]];
  const barWidth = Math.max(3, width - 2 * (nameWidth + 4) - 2);
  return world.market.transit.flatMap((shipment) => {
    const span = Math.max(1, shipment.arrivalTick - shipment.departureTick);
    const ratio = (world.tick - shipment.departureTick) / span;
    const turned = Boolean(shipment.interruption);
    const detail = turned
      ? [seg(label('turned_back'), 'report_bad'), seg(` · ${label(shipment.interruption)}`, 'report_bad'),
        seg(` · ${label('settles', { tick: shipment.arrivalTick })}`, 'menu_muted')]
      : [seg(label('due', { tick: shipment.arrivalTick }), 'menu_muted')];
    return [
      [...hold(shipment.senderId), seg(' '), ...tripBar(barWidth, ratio, index[shipment.senderId], turned), seg(' '),
        ...hold(shipment.receiverId)],
      [seg('    '), ...pair(shipment.give, shipment.want), seg('  '), ...detail],
    ];
  });
}

// Why an offer still stands: the receiver is short of what it is offered, or the sender of what it asks for;
// with neither short any more it is accepted only if a need comes back before it expires.
function offerReason(ctx, offer) {
  const { world, label, names, lowerGood } = ctx;
  const sender = world.kingdoms[ctx.index[offer.senderId]];
  const receiver = world.kingdoms[ctx.index[offer.receiverId]];
  const { settings } = world.market;
  if (stockView(receiver, settings, offer.give.good).shortage > 0) {
    return label('reason_short', { name: names[offer.receiverId], good: lowerGood(offer.give.good) });
  }
  if (stockView(sender, settings, offer.want.good).shortage > 0) {
    return label('reason_short', { name: names[offer.senderId], good: lowerGood(offer.want.good) });
  }
  return null;
}

// The offers waiting, two rows each: who offers what to whom and the time left, then why.
function offerRows(ctx, width) {
  const { world, label, hold, pair } = ctx;
  if (!world.market.offers.length) return [[seg(label('no_offers'), 'menu_muted')]];
  return world.market.offers.flatMap((offer) => {
    const life = Math.max(1, offer.expiresTick - offer.createdTick);
    const left = Math.max(0, offer.expiresTick - world.tick);
    const head = [...hold(offer.senderId), seg('  '), ...pair(offer.give, offer.want), seg('  '), ...hold(offer.receiverId)];
    const clock = [...bar(6, left / life, 'menu_heading', 'menu_divider', '▮', '▯'), seg(` ${label('left', { ticks: left })}`, 'menu_muted')];
    const gap = width - rowLength(head) - rowLength(clock);
    const reason = offerReason(ctx, offer);
    return [
      gap >= 2 ? [...head, seg(' '.repeat(gap)), ...clock] : head,
      [seg('    '), ...(gap >= 2 ? [] : [...clock, seg('  ')]),
        reason ? seg(`▸ ${reason}`, 'report_watch') : seg(`▸ ${label('reason_none')}`, 'menu_muted')],
    ];
  });
}

function caravansTab(ctx, width) {
  return [
    ...tiles(ctx, width),
    rule(ctx.label('section_transit'), width),
    ...caravanRows(ctx, width),
    [],
    rule(ctx.label('section_offers'), width),
    ...offerRows(ctx, width),
  ];
}

// Every route: status, the two holds, length and travel time, then its load bar and a blockade's end.
function routesTab(ctx, width) {
  const { world, label, hold } = ctx;
  const { market } = world;
  const open = market.routes.filter((route) => routeStatus(world, route) === 'open').length;
  const used = market.routes.reduce((sum, route) => sum + usedCapacity(market, route.id), 0);
  const capacity = market.routes.reduce((sum, route) => sum + route.capacityLots, 0);
  const rows = [[seg(label('routes_summary', { count: market.routes.length, open, used, capacity }), 'menu_muted')], []];
  for (const route of market.routes) {
    const status = routeStatus(world, route);
    const [glyph, key] = STATUS_GLYPH[status] || STATUS_GLYPH.closed;
    const [a, b] = route.endpoints;
    const head = [seg(`${glyph} `, key), ...hold(a), seg(' ↔ ', 'menu_muted'), ...hold(b)];
    const facts = route.travelTicks
      ? seg(`  ${label('route_facts', { distance: route.path.length - 1, ticks: route.travelTicks })}`, 'menu_muted')
      : seg(`  ${label('unreachable')}`, 'report_bad');
    rows.push([...head, facts]);
    const load = usedCapacity(market, route.id);
    const share = route.capacityLots ? load / route.capacityLots : 0;
    const loadKey = share >= 0.9 ? 'report_bad' : share >= 0.5 ? 'report_watch' : 'report_good';
    const barWidth = Math.max(4, Math.min(24, width - 40));
    const contest = market.diplomacy?.routes[route.id];
    const note = status === 'blocked' ? [seg(`  ${label('blocked_until', { tick: route.blockedUntilTick })}`, 'report_bad')]
      : status === 'contested' ? [seg(`  ${label('contested_until', { tick: contest.until })}`, 'report_bad')]
        : status !== 'open' ? [seg(`  ${label(status)}`, STATUS_GLYPH[status]?.[1] || 'menu_muted')]
          : contest?.stage === 'truce' ? [seg(`  ${label('truce_until', { tick: contest.until })}`, 'report_watch')] : [];
    rows.push([seg(`  ${label('load')} `, 'menu_muted'), ...bar(barWidth, share, loadKey),
      seg(` ${load}/${route.capacityLots}`, 'menu_value'), ...note]);
  }
  return rows;
}

// Lots delivered per good with their whole flow, then every hold's barter as bars.
function goodsTab(ctx, width) {
  const { world, label, goodName, hold } = ctx;
  const { totals, transit } = world.market;
  const moving = Object.fromEntries(GOODS.map((good) => [good, transit.reduce((sum, shipment) =>
    sum + shipmentLegs(shipment).reduce((legs, leg) => legs + (leg.good === good ? leg.lots : 0), 0), 0)]));
  const most = Math.max(1, ...GOODS.map((good) => totals.delivered[good]));
  const nameWidth = Math.max(...GOODS.map((good) => Array.from(goodName(good)).length)) + 1;
  const barWidth = Math.max(4, width - nameWidth - 8);
  const rows = [rule(label('section_goods'), width)];
  for (const good of GOODS) {
    const name = goodName(good);
    rows.push([seg(name + ' '.repeat(nameWidth - Array.from(name).length), `menu_bar_${good}`),
      ...bar(barWidth, totals.delivered[good] / most, `menu_bar_${good}`), seg(` ${totals.delivered[good]}`, 'menu_heading')]);
    rows.push([seg(' '.repeat(nameWidth)), seg(label('goods_flow', { departed: totals.departed[good],
      returned: totals.returned[good], lost: totals.lost[good], transit: moving[good] }), 'menu_muted')]);
  }
  rows.push([], rule(label('section_holds'), width));
  const holdTotals = world.market.holdTotals || {};
  const busiest = Math.max(1, ...Object.values(holdTotals).flatMap(({ sent, received }) => [sent, received]));
  const holdBar = Math.max(3, Math.floor((width - ctx.nameWidth - 20) / 2));
  for (const kingdom of world.kingdoms) {
    const { sent = 0, received = 0 } = holdTotals[kingdom.id] || {};
    rows.push([...hold(kingdom.id), seg('  ↑ ', 'menu_muted'), ...bar(holdBar, sent / busiest, 'menu_bar_population'),
      seg(` ${sent}`.padEnd(4), 'menu_value'), seg('  ↓ ', 'menu_muted'), ...bar(holdBar, received / busiest, 'menu_bar_food'),
      seg(` ${received}`, 'menu_value')]);
  }
  rows.push([seg(label('holds_key'), 'menu_muted')]);
  return rows;
}

// The market chronicle, newest first: tick, icon, kind, the holds and goods involved (only the events `filter`
// keeps, when given).
function chronicleTab(ctx, width = 0, filter = null) {
  const { world, label, hold, pair } = ctx;
  const { market } = world;
  const events = filter ? market.chronicle.filter(filter) : market.chronicle;
  if (!events.length) return filter ? [] : [[seg(label('no_events'), 'menu_muted')]];
  const routeNames = (ids) => ids.map((id) => market.routes.find((route) => route.id === id)).filter(Boolean)
    .map((route) => route.endpoints.map((id) => ctx.names[id]).join(' ↔ ')).join(', ');
  const amounts = (balance) => GOODS.filter((good) => balance[good]).map((good) => `${balance[good]} ${ctx.goodName(good)}`).join(' · ') || '0';
  const tickWidth = String(world.tick).length;
  return events.slice().reverse().map((event) => {
    const [icon, key] = EVENT_ICON[event.type] || ['·', 'menu_muted'];
    const head = [seg(String(event.tick).padStart(tickWidth), 'menu_muted'), seg(` ${icon} `, key),
      seg(label(`ev_${event.type}`).padEnd(10), key === 'menu_muted' ? 'menu_muted' : 'menu_heading'), seg(' ')];
    if (event.type === 'blockade') return [...head, seg(label('ev_blockade_detail', { count: event.routeIds.length, routes: routeNames(event.routeIds), tick: event.untilTick }), 'report_bad')];
    if (event.type === 'reopened') return [...head, seg(routeNames(event.routeIds), 'report_good')];
    const diplomatic = diplomacyEvent(ctx, event, routeNames, amounts);
    if (diplomatic) return [...head, ...diplomatic];
    const holds = [...hold(event.senderId, 0), seg(' → ', 'menu_muted'), ...hold(event.receiverId, 0)];
    if (event.give && event.want) return [...head, ...holds, seg('  '), ...pair(event.give, event.want)];
    if (event.type === 'cancelled') {
      return [...head, ...holds, seg(`  ${label('ev_cancelled_detail', { returned: amounts(event.returned), lost: amounts(event.lost) })}`, 'report_bad')];
    }
    return [...head, ...holds];
  });
}

// The rest of a diplomatic chronicle row (who did what to whom, and until when), or null for market events.
function diplomacyEvent(ctx, event, routeNames, amounts) {
  const { label, hold, lots } = ctx;
  const pairOf = (a, b) => [...hold(a, 0), seg(' ↔ ', 'menu_muted'), ...hold(b, 0)];
  const arrow = (a, b) => [...hold(a, 0), seg(' → ', 'menu_muted'), ...hold(b, 0)];
  switch (event.type) {
    case 'pact_offered': return arrow(event.proposerId, event.partnerId);
    case 'pact_lapsed': return arrow(event.proposerId, event.partnerId);
    case 'pact_signed': return [...pairOf(...event.members), seg(`  ${label('ev_until', { tick: event.endTick })}`, 'menu_muted')];
    case 'pact_expired':
    case 'pact_ended': return [...pairOf(...event.members), seg(`  ${label('ev_pact_lots', { lots: event.lots })}`, 'menu_muted')];
    case 'pact_broken': return [...pairOf(...event.members), seg(`  ${label('ev_broken_by')} `, 'report_bad'), ...hold(event.breakerId, 0)];
    case 'aid_requested':
    case 'aid_lapsed': return [...arrow(event.requesterId, event.donorId), seg('  '), ...lots({ good: event.good, lots: event.lots })];
    case 'aid_sent':
    case 'aid_delivered': return [...arrow(event.senderId, event.receiverId), seg('  '), ...lots(event.give)];
    case 'contest': {
      const by = event.contesterId ? [...hold(event.contesterId, 0), seg(' ')] : [seg(`${label('ev_scenario')} `, 'menu_muted')];
      return [...by, seg(label('ev_contest_detail', { route: routeNames([event.routeId]), tick: event.untilTick }), 'report_bad')];
    }
    case 'truce': return [seg(label('ev_truce_detail', { route: routeNames([event.routeId]), tick: event.untilTick }), 'report_watch')];
    case 'calm': return [seg(routeNames([event.routeId]), 'report_good')];
    case 'blight': {
      const lost = Object.fromEntries(GOODS.map((good) => [good, 0]));
      lost[event.good] = Object.values(event.losses).reduce((sum, value) => sum + value, 0);
      return [...Object.keys(event.losses).flatMap((id) => [...hold(id, 0), seg(' ')]),
        seg(label('ev_blight_detail', { lost: amounts(lost) }), 'report_bad')];
    }
    default: return null;
  }
}

// The diplomatic picture: the tally, trust between every pair (a pact marked), pacts and alliances, aid
// requests open and roads under contest or truce.
function diplomacyTab(ctx, width) {
  const { world, label, hold, lots } = ctx;
  const diplomacy = world.market.diplomacy;
  if (!diplomacy) return [[seg(label('diplomacy_off'), 'menu_muted')]];
  const { totals, settings } = diplomacy;
  const rows = [[seg(label('diplomacy_summary', { pacts: totals.pacts, kept: totals.kept, broken: totals.broken,
    aid: totals.aidDelivered, contests: totals.contests }), 'menu_muted')], [], rule(label('section_relations'), width)];
  const pactKeys = new Set(diplomacy.pacts.filter(({ status }) => status === 'active').map(({ members }) => members.join('~')));
  const barWidth = Math.max(4, Math.min(20, width - 2 * ctx.nameWidth - 34));
  for (const [key, entry] of Object.entries(diplomacy.relations)) {
    const [a, b] = key.split('~');
    const share = entry.trust / settings.maxTrust;
    const trustKey = entry.trust >= settings.pactTrust ? 'report_good' : entry.trust < settings.tensionTrust ? 'report_bad' : 'report_watch';
    rows.push([...hold(a), seg(' ↔ ', 'menu_muted'), ...hold(b), seg(' '), ...bar(barWidth, share, trustKey),
      seg(` ${label('relation_facts', { trust: Math.round(share * 100), deliveries: entry.deliveries })}`, 'menu_muted'),
      ...(pactKeys.has(key) ? [seg(` ♦ ${label('pact_tag')}`, 'report_good')] : [])]);
  }
  rows.push([], rule(label('section_pacts'), width));
  const active = diplomacy.pacts.filter(({ status }) => status === 'active');
  if (!active.length) rows.push([seg(label('no_pacts'), 'menu_muted')]);
  for (const pact of active) {
    rows.push([seg('♦ ', 'report_good'), ...hold(pact.members[0]), seg(' ↔ ', 'menu_muted'), ...hold(pact.members[1]),
      seg(`  ${label('pact_row', { tick: pact.endTick, lots: pact.lots, max: pact.maxLots })}`, 'menu_muted')]);
  }
  for (const group of alliances(diplomacy)) {
    rows.push([seg(`${label('alliance')} `, 'report_good'), ...group.flatMap((id) => [...hold(id, 0), seg(' ')])]);
  }
  rows.push([], rule(label('section_requests'), width));
  if (!diplomacy.requests.length) rows.push([seg(label('no_requests'), 'menu_muted')]);
  for (const request of diplomacy.requests) {
    rows.push([seg('? ', 'report_watch'), ...hold(request.requesterId), seg(' → ', 'menu_muted'), ...hold(request.donorId), seg('  '),
      ...lots({ good: request.good, lots: request.lots }), seg(`  ${label('request_row', { tick: request.expiresTick })}`, 'menu_muted')]);
  }
  const strained = world.market.routes.filter((route) => diplomacy.routes[route.id].stage !== 'calm'
    || diplomacy.routes[route.id].tension > 0);
  if (strained.length) {
    rows.push([], rule(label('section_contests'), width));
    for (const route of strained) {
      const state = diplomacy.routes[route.id];
      const note = state.stage === 'contest' ? seg(label('contested_until', { tick: state.until }), 'report_bad')
        : state.stage === 'truce' ? seg(label('truce_until', { tick: state.until }), 'report_watch')
          : seg(label('tension', { value: state.tension, threshold: settings.tensionThreshold }), 'report_watch');
      rows.push([...hold(route.endpoints[0]), seg(' ↔ ', 'menu_muted'), ...hold(route.endpoints[1]), seg('  '), note]);
    }
  }
  return rows;
}

const BUILDERS = { caravans: caravansTab, routes: routesTab, goods: goodsTab, diplomacy: diplomacyTab, chronicle: chronicleTab };

// Normalize a tab index to the tab list.
function marketTab(value) {
  const count = TABS.length;
  return ((Math.trunc(Number(value) || 0) % count) + count) % count;
}

// The market panel of a world `width` cells wide: its title, tab names and body rows for the tab chosen.
function buildMarketPanel(world, config, width, tab, scroll) {
  const ctx = context(world, config);
  const selected = marketTab(tab);
  return {
    title: ctx.label('title'),
    tabs: TABS.map((id) => ctx.label(`tab_${id}`)),
    selectedTab: selected,
    header: [],
    body: BUILDERS[TABS[selected]](ctx, width),
    scroll,
  };
}

// The chronicle's rows of the events `filter` keeps, newest first (a realm's dealings), empty when none.
function marketChronicle(world, config, filter) {
  return chronicleTab(context(world, config), 0, filter);
}

module.exports = { MARKET_TABS: TABS, buildMarketPanel, marketChronicle, marketTab };
