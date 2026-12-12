'use strict';

// The Unicode characters a TrueType font draws (its `cmap` table, formats 4 and 12) and its full name: read by the
// glyph and font contracts to check that every extended map glyph is in the shipped font (`display.font`, E254).
const fs = require('fs');

// Offset of a table in the font's directory, or null.
function findTable(buffer, tag) {
  const count = buffer.readUInt16BE(4);
  for (let k = 0; k < count; k += 1) {
    const record = 12 + 16 * k;
    if (buffer.toString('ascii', record, record + 4) === tag) return buffer.readUInt32BE(record + 8);
  }
  return null;
}

// Code points of one format 4 subtable (segments of 16-bit ranges).
function readFormat4(buffer, table, into) {
  const segments = buffer.readUInt16BE(table + 6) / 2;
  const ends = table + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const ranges = deltas + segments * 2;
  for (let s = 0; s < segments; s += 1) {
    const end = buffer.readUInt16BE(ends + 2 * s);
    const start = buffer.readUInt16BE(starts + 2 * s);
    const delta = buffer.readInt16BE(deltas + 2 * s);
    const rangeOffset = buffer.readUInt16BE(ranges + 2 * s);
    for (let code = start; code <= end && code !== 0xffff; code += 1) {
      let glyph;
      if (rangeOffset === 0) glyph = (code + delta) & 0xffff;
      else {
        glyph = buffer.readUInt16BE(ranges + 2 * s + rangeOffset + 2 * (code - start));
        if (glyph) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph) into.add(code);
    }
  }
}

// Code points of one format 12 subtable (groups of 32-bit ranges).
function readFormat12(buffer, table, into) {
  const groups = buffer.readUInt32BE(table + 12);
  for (let g = 0; g < groups; g += 1) {
    const record = table + 16 + 12 * g;
    const start = buffer.readUInt32BE(record);
    const end = buffer.readUInt32BE(record + 4);
    const glyph = buffer.readUInt32BE(record + 8);
    for (let code = start; code <= end; code += 1) if (glyph + (code - start)) into.add(code);
  }
}

// The font's full name (name id 4), Windows or Unicode platform first.
function fullName(buffer) {
  const table = findTable(buffer, 'name');
  if (table === null) return '';
  const count = buffer.readUInt16BE(table + 2);
  const strings = table + buffer.readUInt16BE(table + 4);
  let found = '';
  for (let k = 0; k < count; k += 1) {
    const record = table + 6 + 12 * k;
    if (buffer.readUInt16BE(record + 6) !== 4) continue;
    const platform = buffer.readUInt16BE(record);
    const raw = Buffer.from(buffer.subarray(strings + buffer.readUInt16BE(record + 10),
      strings + buffer.readUInt16BE(record + 10) + buffer.readUInt16BE(record + 8)));
    const text = platform === 3 || platform === 0 ? raw.swap16().toString('utf16le') : raw.toString('latin1');
    if (platform === 3 || !found) found = text;
  }
  return found;
}

// Read a TrueType font file: its full name and the set of code points it draws.
function readFont(file) {
  const buffer = fs.readFileSync(file);
  const codePoints = new Set();
  const cmap = findTable(buffer, 'cmap');
  if (cmap !== null) {
    const subtables = buffer.readUInt16BE(cmap + 2);
    for (let k = 0; k < subtables; k += 1) {
      const record = cmap + 4 + 8 * k;
      const platform = buffer.readUInt16BE(record);
      const encoding = buffer.readUInt16BE(record + 2);
      if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) continue;
      const table = cmap + buffer.readUInt32BE(record + 4);
      const format = buffer.readUInt16BE(table);
      if (format === 4) readFormat4(buffer, table, codePoints);
      else if (format === 12) readFormat12(buffer, table, codePoints);
    }
  }
  return { name: fullName(buffer), codePoints };
}

module.exports = { readFont };
