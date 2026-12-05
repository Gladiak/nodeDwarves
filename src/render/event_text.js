'use strict';

const { languageOf, localeTable, SOURCE_LANGUAGE } = require('../i18n');

// Event texts on screen in the player's language (presentation only). Events keep the English message the
// simulation wrote (saves, Chronicle exports and training read it), so the translation happens at draw time:
// each English message template of the simulation is a pattern in `locales/en/events.json` ("Build:
// {structure}"), its translation sits under the same key in the other languages, and a message is matched
// against the patterns with names, places and numbers captured and put back. The placeholder name says what a
// capture is: `n` a number (kept), `structure` a structure id ("brewery_27" -> its label and number), `res` a
// resource id, `id` a snake_case token (scar, vow, doctrine, outcome), `goods` a comma list of resource
// amounts and short phrases, `list` a " | " list of phrases; any other name is free text kept as written
// unless it is one of the known generic phrases (weather names, depth labels, decree and rite names). A
// message no pattern matches stays English. Never draws Math.random and never changes the event.

const NUMBER = '[-+]?\\d+(?:\\.\\d+)?';
const CAPTURES = {
  n: NUMBER,
  structure: '[a-z][a-z_]*?_\\d+',
  res: '[a-z][a-z0-9_]*',
  id: '[a-z][a-z0-9_]*',
  goods: '.+?',
  list: '.+?',
  text: '.+?',
};
// Patterns too generic to try without the event type that produces them.
const TYPE_GUARDS = { landmark_condition: /^landmark\./ };
const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;
const SAGA_JOIN = ' Then: ';
// Deed summaries and Chronicle claims keep the first 180 or 220 characters of a message.
const TRUNCATION_MIN = 180;
const PREFIX_MIN_LITERAL = 4;
const CACHE_LIMIT = 4096;
const PHRASE_DEPTH = 2;

// Locale keys of every table (written out so the i18n contract sees which keys the code reads).
const KEYS = {
  patterns: (id) => `events.patterns.${id}`,
  phrases: (id) => `events.phrases.${id}`,
  structures: (id) => `events.structures.${id}`,
  resources: (id) => `events.resources.${id}`,
  tokens: (id) => `events.tokens.${id}`,
  metrics: (id) => `events.metrics.${id}`,
  consequence: (id) => `events.consequence.${id}`,
  joiners: (id) => `events.joiners.${id}`,
  chapters: (id) => `events.chapters.${id}`,
  transition: (id) => `events.transition.${id}`,
  fallback: (id) => `events.fallback.${id}`,
  categories: (id) => `events.categories.${id}`,
};

const compiled = new Map();

// The kind of a placeholder from its name, trailing digits ignored ("n2" -> "n", "name" -> "text").
function placeholderKind(name) {
  const base = String(name).replace(/\d+$/, '');
  return Object.hasOwn(CAPTURES, base) ? base : 'text';
}

// Escape a literal for a regular expression.
function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Compile one English template into an anchored matcher, plus a prefix matcher for cut messages (the trailing
// literal dropped and the last capture open to the end) when the template ends on free text.
function compileTemplate(template) {
  const names = [];
  const parts = [];
  let literal = 0;
  let last = 0;
  for (const match of String(template).matchAll(PLACEHOLDER)) {
    const text = template.slice(last, match.index);
    parts.push(escapeRegex(text));
    literal += text.length;
    names.push(match[1]);
    parts.push(`(${CAPTURES[placeholderKind(match[1])]})`);
    last = match.index + match[0].length;
  }
  const tail = template.slice(last);
  literal += tail.length;
  const regex = new RegExp(`^${parts.join('')}${escapeRegex(tail)}$`);
  let prefix = null;
  const lastName = names[names.length - 1];
  // Only a template with enough literal text before its last capture can recognise a cut start.
  const leading = literal - tail.length;
  if (lastName && ['text', 'goods', 'list'].includes(placeholderKind(lastName)) && leading >= PREFIX_MIN_LITERAL) {
    prefix = new RegExp(`^${parts.slice(0, -1).join('')}(.+)$`);
  }
  return { regex, prefix, names, literal };
}

// The ids of one locale group, in file order ("events.patterns.build" -> "build").
function groupIds(table, prefix) {
  return Object.keys(table).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
}

// A Map of one group: id -> text in the language, English where the language lacks the key.
function groupMap(english, local, group) {
  const key = KEYS[group];
  const ids = groupIds(english, key(''));
  return new Map(ids.map((id) => [id, Object.hasOwn(local, key(id)) ? local[key(id)] : english[key(id)]]));
}

// A Map of one group keyed by its English text: English -> text in the language.
function reverseMap(english, local, group) {
  const key = KEYS[group];
  const ids = groupIds(english, key(''));
  return new Map(ids.filter((id) => Object.hasOwn(local, key(id))).map((id) => [english[key(id)], local[key(id)]]));
}

// Compile (once) the tables of one language.
function tablesFor(language) {
  if (compiled.has(language)) return compiled.get(language);
  const english = localeTable(SOURCE_LANGUAGE);
  const local = localeTable(language);
  const patterns = [];
  for (const id of groupIds(english, KEYS.patterns(''))) {
    const target = local[KEYS.patterns(id)];
    if (typeof target !== 'string') continue;
    patterns.push({ id, target, guard: TYPE_GUARDS[id] || null, ...compileTemplate(english[KEYS.patterns(id)]) });
  }
  // Most literal text first, so a specific template wins over a looser one that would also match.
  patterns.sort((left, right) => right.literal - left.literal || left.names.length - right.names.length);
  const phraseExact = new Map();
  const phrasePatterns = [];
  for (const id of groupIds(english, KEYS.phrases(''))) {
    const source = english[KEYS.phrases(id)];
    const target = local[KEYS.phrases(id)];
    if (typeof target !== 'string') continue;
    if (source.includes('{')) phrasePatterns.push({ id, target, ...compileTemplate(source) });
    else phraseExact.set(source, target);
  }
  phrasePatterns.sort((left, right) => right.literal - left.literal);
  const resources = groupMap(english, local, 'resources');
  const resourceIds = [...resources.keys()].sort((left, right) => right.length - left.length);
  const tables = {
    patterns,
    phraseExact,
    phrasePatterns,
    structures: groupMap(english, local, 'structures'),
    resources,
    resourceRegex: resourceIds.length ? new RegExp(`\\b(${resourceIds.map(escapeRegex).join('|')})\\b`, 'g') : null,
    tokens: groupMap(english, local, 'tokens'),
    metrics: groupMap(english, local, 'metrics'),
    consequence: groupMap(english, local, 'consequence'),
    joiners: groupMap(english, local, 'joiners'),
    fallback: groupMap(english, local, 'fallback'),
    categories: groupMap(english, local, 'categories'),
    chapters: reverseMap(english, local, 'chapters'),
    transition: reverseMap(english, local, 'transition'),
    cache: new Map(),
  };
  compiled.set(language, tables);
  return tables;
}

// A snake_case token as words ("inherited_grudge" -> "inherited grudge").
function humanize(value) {
  return String(value || '').replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Fill a translated template with translated captures; an unknown placeholder stays visible.
function fill(target, values) {
  return String(target).replace(PLACEHOLDER, (match, name) => (Object.hasOwn(values, name) ? values[name] : match));
}

// A free-text capture: a known generic phrase in the language, else the text as written (names, places).
function translateFree(tables, text, depth = 0) {
  const value = String(text);
  if (tables.phraseExact.has(value)) return tables.phraseExact.get(value);
  if (depth >= PHRASE_DEPTH) return value;
  for (const phrase of tables.phrasePatterns) {
    const match = phrase.regex.exec(value);
    if (match) return fill(phrase.target, captureValues(tables, phrase.names, match, depth + 1));
  }
  return value;
}

// Resource ids inside a text in the language ("stone->wood x2" -> "pietra->legno x2").
function translateResourceWords(tables, text) {
  if (!tables.resourceRegex) return text;
  return String(text).replace(tables.resourceRegex, (word) => tables.resources.get(word) || word);
}

// A structure id as its label and number ("brewery_27" -> "birrificio 27").
function translateStructure(tables, value) {
  const match = /^([a-z][a-z_]*?)_(\d+)$/.exec(String(value));
  if (!match) return value;
  return `${tables.structures.get(match[1]) || humanize(match[1])} ${match[2]}`;
}

// One capture translated by its kind.
function translateCapture(tables, kind, value, depth) {
  if (kind === 'n') return value;
  if (kind === 'structure') return translateStructure(tables, value);
  if (kind === 'res') return tables.resources.get(value) || humanize(value);
  if (kind === 'id') return tables.tokens.get(value) || humanize(value);
  if (kind === 'goods') {
    return String(value).split(', ').map((item) => {
      const phrase = translateFree(tables, item, depth);
      return phrase !== item ? phrase : translateResourceWords(tables, item);
    }).join(', ');
  }
  if (kind === 'list') return String(value).split(' | ').map((item) => translateFree(tables, item, depth)).join(' | ');
  return translateFree(tables, value, depth);
}

// The translated captures of a match, keyed by placeholder name.
function captureValues(tables, names, match, depth = 0) {
  const values = {};
  names.forEach((name, index) => {
    values[name] = translateCapture(tables, placeholderKind(name), match[index + 1], depth);
  });
  return values;
}

// Match one whole message (or the cut start of one) against the pattern table; null when nothing matches.
function matchMessage(tables, text, type) {
  for (const pattern of tables.patterns) {
    if (pattern.guard && !pattern.guard.test(type)) continue;
    const match = pattern.regex.exec(text);
    if (match) return fill(pattern.target, captureValues(tables, pattern.names, match));
  }
  if (text.length < TRUNCATION_MIN) return null;
  // A cut message: the longest template whose start fits, the rest of the text kept in the last capture.
  for (const pattern of tables.patterns) {
    if (!pattern.prefix || (pattern.guard && !pattern.guard.test(type))) continue;
    const match = pattern.prefix.exec(text);
    if (!match) continue;
    const values = captureValues(tables, pattern.names, match);
    const lastName = pattern.names[pattern.names.length - 1];
    const lastIndex = pattern.target.lastIndexOf(`{${lastName}}`);
    // Drop the translated text after the cut capture: the English message was cut there too.
    const cut = lastIndex >= 0 ? pattern.target.slice(0, lastIndex + lastName.length + 2) : pattern.target;
    return fill(cut, values);
  }
  return null;
}

// The id of the pattern a whole message matches among those a language translates (null when none), for
// coverage checks.
function eventPatternId(text, entry = null, language = 'it') {
  const tables = tablesFor(language);
  const type = entry && typeof entry.type === 'string' ? entry.type : '';
  const found = tables.patterns.find((pattern) => (!pattern.guard || pattern.guard.test(type)) && pattern.regex.test(String(text)));
  return found ? found.id : null;
}

// Translate one message, a Story Director chapter ("A Then: B") translated part by part.
function translateMessage(tables, text, type) {
  if (text.includes(SAGA_JOIN)) {
    const joiner = ` ${tables.joiners.get('then') || 'Then'}: `;
    return text.split(SAGA_JOIN).map((part) => matchMessage(tables, part, type) ?? part).join(joiner);
  }
  return matchMessage(tables, text, type) ?? text;
}

// An event message (or a saga summary, deed summary or Chronicle claim made from one) in the config's
// language. English, empty and non-string texts come back unchanged (the same value); a message no pattern
// matches stays English. `entry` (optional) is the event, whose type unlocks the type-guarded patterns.
function translateEventText(text, config, entry = null) {
  if (typeof text !== 'string' || !text) return text;
  const language = languageOf(config);
  if (language === SOURCE_LANGUAGE) return text;
  const tables = tablesFor(language);
  const type = entry && typeof entry.type === 'string' ? entry.type : '';
  const cacheKey = `${type}\u0000${text}`;
  if (tables.cache.has(cacheKey)) return tables.cache.get(cacheKey);
  const translated = translateMessage(tables, text, type);
  if (tables.cache.size >= CACHE_LIMIT) tables.cache.clear();
  tables.cache.set(cacheKey, translated);
  return translated;
}

// A generic label (actor, place, weather, decree or rite name, structure id or kind) in the config's
// language; names stay.
function translatePhrase(text, config) {
  if (typeof text !== 'string' || !text) return text;
  const language = languageOf(config);
  if (language === SOURCE_LANGUAGE) return text;
  const tables = tablesFor(language);
  if (tables.structures.has(text)) return tables.structures.get(text);
  const structure = /^([a-z][a-z_]*?)_(\d+)$/.exec(text);
  if (structure && tables.structures.has(structure[1])) return translateStructure(tables, text);
  return translateFree(tables, text);
}

// A Chronicle chapter title ("Settlement Growth") in the config's language.
function translateChapterTitle(title, config) {
  if (typeof title !== 'string' || languageOf(config) === SOURCE_LANGUAGE) return title;
  return tablesFor(languageOf(config)).chapters.get(title) || title;
}

// The cycle-transition message in the config's language when it is one of the stock English messages.
function translateTransitionMessage(message, config) {
  if (typeof message !== 'string' || languageOf(config) === SOURCE_LANGUAGE) return message;
  return tablesFor(languageOf(config)).transition.get(message) || message;
}

// A Story Director focus type for the ribbon's fallback rows: its category word in the config's language.
function translateFocusType(type, config) {
  const text = humanize(type);
  const language = languageOf(config);
  if (language === SOURCE_LANGUAGE || !text) return text;
  const category = String(type).split('.')[0];
  return tablesFor(language).categories.get(category) || text;
}

// The ribbon's stock "Major event" fallback in the config's language.
function translateFallbackAction(config) {
  const language = languageOf(config);
  return language === SOURCE_LANGUAGE ? 'Major event' : (tablesFor(language).fallback.get('major_event') || 'Major event');
}

// A consequence token (target id, kind or metric) in the language: structure ids, tokens, metrics, phrases.
function consequenceToken(tables, value, group) {
  const raw = String(value || '');
  if (!raw) return '';
  if (/^[a-z][a-z_]*?_\d+$/.test(raw) && tables.structures.has(raw.replace(/_\d+$/, ''))) return translateStructure(tables, raw);
  const snake = raw.replace(/\./g, '_');
  const known = (group && tables[group].get(raw)) || tables.tokens.get(raw) || tables.tokens.get(snake)
    || tables.metrics.get(raw) || tables.resources.get(raw);
  return known || translateFree(tables, humanize(raw));
}

// The first consequence of an event as a short phrase in a non-English language (the English form is built by
// the ribbon itself); same shapes as the English: created, destroyed, died, injured, unlocked, began or ended,
// a value with its metric.
function formatConsequenceText(consequences, config) {
  const language = languageOf(config);
  if (language === SOURCE_LANGUAGE) return null;
  const tables = tablesFor(language);
  const entry = Array.isArray(consequences) ? consequences.find(Boolean) : null;
  if (!entry || typeof entry !== 'object') return '';
  const kind = String(entry.kind || 'status');
  const template = (id) => tables.consequence.get(id) || `{metric} {target}`;
  const metric = consequenceToken(tables, entry.metric || kind || 'outcome', 'metrics');
  const target = consequenceToken(tables, entry.targetId || entry.targetKind || 'target');
  if (kind === 'create') return fill(template('create'), { target: consequenceToken(tables, entry.targetKind) });
  if (['destroy', 'death', 'injury', 'unlock'].includes(kind)) return fill(template(kind), { target });
  if (typeof entry.value === 'boolean') {
    const stateMetric = String(entry.metric || '').replace(/_active$/i, '');
    const label = stateMetric ? consequenceToken(tables, stateMetric, 'metrics') : target;
    return fill(template(entry.value ? 'began' : 'ended'), { metric: label || target });
  }
  const unit = entry.unit ? ` ${consequenceToken(tables, entry.unit)}` : '';
  if (typeof entry.value === 'string' && entry.value) {
    return fill(template('value_text'), { metric, value: consequenceToken(tables, entry.value) });
  }
  if (typeof entry.value === 'number' && entry.unit === 'ratio') {
    return fill(template('value'), { metric, value: `${Math.round(entry.value * 100)}%`, unit: '' }).trim();
  }
  if (typeof entry.value === 'number') {
    const value = Number.isInteger(entry.value) ? String(entry.value) : entry.value.toFixed(2);
    return fill(template('value'), { metric, value, unit }).trim();
  }
  return fill(template('kind_target'), { kind: consequenceToken(tables, kind), target }).trim();
}

module.exports = {
  translateEventText,
  eventPatternId,
  translatePhrase,
  translateChapterTitle,
  translateTransitionMessage,
  translateFocusType,
  translateFallbackAction,
  formatConsequenceText,
};
