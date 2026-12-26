'use strict';

// Colony blocks: one colony serialized on its own (`session/save_bytes.js`), the unit of World map saves (schema 2) and of the
// pooled executor's checkpoints. The domestic policy every colony shares is left out of each block and kept
// once beside them; a block marks the place with SHARED_POLICY and decoding puts the shared object back, so
// colonies keep sharing one policy as they do in the serial oracle.

const crypto = require('node:crypto');
const { serializeSave, deserializeSave } = require('../../session/save_bytes');
const { validateGameSession } = require('../../session/game_session');

const SHARED_POLICY = 'nodedwarves-kingdoms-shared-policy';

// Validate one colony and serialize it without its policy.
function encodeColony(session) {
  validateGameSession(session);
  const { policy } = session;
  if (!policy) return serializeSave(session);
  session.policy = SHARED_POLICY;
  try {
    return serializeSave(session);
  } finally {
    session.policy = policy;
  }
}

// A colony from its block, with the shared policy put back where the block marks it.
function decodeColony(bytes, policy) {
  const session = deserializeSave(bytes);
  if (session?.policy === SHARED_POLICY) {
    if (!policy) throw new Error('A colony block needs the shared policy, which is missing.');
    session.policy = policy;
  }
  return session;
}

function blockHash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// The policy a world's colonies share, or null.
function sharedPolicy(sessions) {
  return sessions.find((session) => session?.policy)?.policy || null;
}

// A transferable copy of a serialized block: v8 buffers own their memory, other views are copied.
function transferable(bytes) {
  return bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.length ? bytes : new Uint8Array(bytes);
}

function asBuffer(bytes) {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

module.exports = { SHARED_POLICY, asBuffer, blockHash, decodeColony, encodeColony, sharedPolicy, transferable };
