/** What to do when the system refuses: agents such as Codex run their commands in a closed-off area. */
export const CLOSED_OFF = 'If an agent ran this in a closed-off area (sandbox), it has to run it outside that area. You can also run it yourself in a terminal window.';
export const isRefused = (err) => ['EPERM', 'EACCES', 'EROFS'].includes(err?.code);

/** Error with a stable machine-readable code. Messages are safe to show and never contain input values. */
export class CounterphaseError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {Record<string, unknown>} [details]
   */
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'CounterphaseError';
    this.code = code;
    this.details = details;
  }
}
