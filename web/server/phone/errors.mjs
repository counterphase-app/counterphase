/** Error with a stable code. Messages never contain key material or record content. */
export class PhoneLinkError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'PhoneLinkError';
    this.code = code;
  }
}
