/**
 * Why an account could not be read. The kind decides what happens next:
 * - signin      The sign-in was refused. Wait for the person, because repeated attempts can lock an account.
 * - attention   Probably needs the person, such as a wrong server name. Tried again now and then.
 * - temporary   Try again later, with longer and longer pauses.
 * - stopped     Counterphase ended the attempt itself.
 * - refused     The server does not allow this one change, or does not take it, so nothing changed.
 * - gone        The message is no longer where it was.
 * Messages are written here and never repeat what a server sent.
 */
export class AccountError extends Error {
  /**
   * @param {'signin' | 'attention' | 'temporary' | 'stopped' | 'refused' | 'gone'} kind
   * @param {string} message
   */
  constructor(kind, message) {
    super(message);
    this.name = 'AccountError';
    this.kind = kind;
  }
}
