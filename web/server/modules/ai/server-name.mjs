/** The name that an encrypted connection asks for, read from its first message. Everything after that is secret. */

const HANDSHAKE = 22;
const CLIENT_HELLO = 1;
const SERVER_NAME = 0;
/** A first message is about two thousand bytes. */
const MAX_HELLO = 32_768;

/**
 * @param {Buffer} data   What has come in so far
 * @returns {string | null | undefined}   The name, null when there is none or this is something else, and undefined while more is needed
 */
export function readServerName(data) {
  // The message can be spread over several records.
  const parts = [];
  let at = 0;
  let size = 0;
  let wanted = Infinity;
  while (size < wanted) {
    if (data.length > MAX_HELLO) return null;
    if (data.length >= at + 1 && data[at] !== HANDSHAKE) return null;
    if (data.length < at + 5) return undefined;
    const length = data.readUInt16BE(at + 3);
    if (!length) return null;
    if (data.length < at + 5 + length) return undefined;
    parts.push(data.subarray(at + 5, at + 5 + length));
    size += length;
    at += 5 + length;
    const start = Buffer.concat(parts);
    if (start.length >= 4) {
      if (start[0] !== CLIENT_HELLO) return null;
      wanted = 4 + start.readUIntBE(1, 3);
      if (wanted > MAX_HELLO) return null;
    }
  }
  try {
    return nameIn(Buffer.concat(parts).subarray(4, wanted));
  } catch {
    return null;
  }
}

function nameIn(hello) {
  // Version and random number, then three lists that are skipped.
  let at = 34;
  at += 1 + hello.readUInt8(at);
  at += 2 + hello.readUInt16BE(at);
  at += 1 + hello.readUInt8(at);
  const end = at + 2 + hello.readUInt16BE(at);
  if (end !== hello.length) return null;
  at += 2;
  let name = null;
  while (at < end) {
    const type = hello.readUInt16BE(at);
    const length = hello.readUInt16BE(at + 2);
    const body = hello.subarray(at + 4, at + 4 + length);
    if (body.length !== length) return null;
    if (type === SERVER_NAME) {
      // One name of the usual kind, and only once.
      if (name !== null || body.readUInt16BE(0) !== length - 2 || body.readUInt8(2) !== 0 || body.readUInt16BE(3) !== length - 5) return null;
      name = body.toString('latin1', 5);
    }
    at += 4 + length;
  }
  return name;
}
