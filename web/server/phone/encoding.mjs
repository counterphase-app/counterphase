/**
 * Byte forms shared with Swift. Foundation writes `Data` as padded standard base64 and refuses anything else, while
 * Buffer.from(…, 'base64') silently skips bad characters, so every decode here checks first.
 */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** @returns {Buffer | null} */
export function fromBase64(value) {
  return typeof value === 'string' && BASE64.test(value) ? Buffer.from(value, 'base64') : null;
}

export const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');

export function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parses JSON that must be an object. @returns {Record<string, any> | null} */
export function parseObject(bytes) {
  try {
    const value = JSON.parse(Buffer.from(bytes).toString('utf8'));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
