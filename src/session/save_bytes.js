'use strict';

// The bytes of a saved session graph (v8's structured clone), readable by both engines the game runs on. The terminal's
// Node and the desktop window's Electron carry different V8 versions, each writing its own wire format version in the
// second byte and refusing any newer one, so a colony saved in the window did not open in a terminal (E303). For every
// kind of value a session holds the two formats are the same but for that label (the engines only choose differently
// between the integer and the fractional form of a whole number past 2^30, and both read both). This module checks it on
// the running engine (a probe of every kind against its pinned bytes) and then writes the lowest label, which every engine
// from that version on reads; an engine whose format really differs keeps its own label.

const v8 = require('node:v8');

const TAG = 0xff;
// The version written, and the newest one known to write the same bytes (the saves the window wrote before E303).
const PORTABLE_VERSION = 15;
const SAME_AS_PORTABLE = 16;

// Every kind of value a session graph may hold: numbers (small, past 2^31, fractional, -0, NaN, infinite), strings of one
// and two bytes a character, undefined, null, sparse and mixed arrays, maps, sets, shared references, typed arrays.
function probeValue() {
  const shared = { id: 1 };
  return { ints: [0, -5, 4e9], doubles: [1.5, -0, NaN, Infinity], text: ['ascii', 'é', '☻日'], flags: [true, false, null, undefined],
    holes: [1, , 3], keys: { 1: 'a', x: undefined }, map: new Map([['k', shared]]), set: new Set([1, 'x']), shared: [shared, shared],
    typed: [new Float32Array([1, 2.5]), new Float64Array([0.1]), new Uint8Array([1, 2, 3]), new Uint16Array([7]), new Int16Array([-5]), new Int32Array([9])] };
}

// The probe's bytes after the label, as format 15 writes them.
const PROBE_HEX = [
  '6f2204696e747341034e00000000000000004e00000000000014c04e0000000065cded412400032207646f75626c657341044e00000000',
  '0000f83f4e00000000000000804e000000000000f87f4e000000000000f07f2400042204746578744103220561736369692201e9006304',
  '3b26e5652400032205666c61677341045446305f2400042205686f6c65736103490049024904490640020322046b6579736f4902220161',
  '2201785f7b0222036d61703b22016b6f2202696449027b013a0222037365742749022201782c02220673686172656441025e085e082400',
  '022205747970656441065c07080000803f000020405c08089a9999999999b93f5c01030102035c040207005c0302fbff5c050409000000',
  '2400067b0a',
].join('');

let portable = null;

// Whether this engine writes the portable format's bytes, label aside (checked once).
function writesPortableBytes() {
  if (portable === null) portable = v8.serialize(probeValue()).toString('hex', 2) === PROBE_HEX;
  return portable;
}

// Serialize a session graph for a save file.
function serializeSave(value) {
  const bytes = v8.serialize(value);
  if (bytes[0] === TAG && bytes[1] > PORTABLE_VERSION && writesPortableBytes()) bytes[1] = PORTABLE_VERSION;
  return bytes;
}

// This engine's own wire format version, the newest it reads.
function engineVersion() {
  return v8.serialize(null)[1];
}

// Read a session graph back, a save of the other engine included; the bytes given are never changed.
function deserializeSave(bytes) {
  const version = bytes[0] === TAG ? bytes[1] : 0;
  if (version <= engineVersion()) return v8.deserialize(bytes);
  if (version > SAME_AS_PORTABLE) {
    throw new Error('This game was saved by a newer engine than this one (the desktop window\'s, or a newer Node.js): open it there.');
  }
  const copy = Buffer.from(bytes);
  copy[1] = PORTABLE_VERSION;
  return v8.deserialize(copy);
}

module.exports = { PORTABLE_VERSION, PROBE_HEX, deserializeSave, probeValue, serializeSave, writesPortableBytes };
