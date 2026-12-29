/** It says what Counterphase does, never what an agent can or cannot do. It stands at the choice itself, where nobody misses it. */
export const NO_LOCK = 'An agent that has its own access can still do so.';

/**
 * Said before anything is connected: a new account is used by the agent from the start, and the person can make it private.
 * Not yet from Comms.
 */
export const NEW_ACCOUNT_LINE = 'Your agent reads what you connect. You can make an account private.';

/**
 * The question in the terminal (`counterphase mail`), where the person types the answer. In the page the same choice is a
 * box that starts unticked, so a new account is used in the Brief unless the person makes it private.
 */

export const ACCOUNT_QUESTION = 'Share this account with your agent?';
/** @type {Record<'mail' | 'calendar', { value: 'agent' | 'none', label: string, text: string }[]>} */
export const ACCOUNT_ANSWERS = {
  mail: [
    { value: 'agent', label: 'Share with your agent', text: 'Your agent can read, label, sort and summarise this mail. If it uses a cloud model, the mail it reads is sent to the cloud.' },
    { value: 'none', label: 'Keep private', text: `Counterphase won’t ask your agent to read, label, sort or summarise this mail. ${NO_LOCK}` },
  ],
  calendar: [
    { value: 'agent', label: 'Share with your agent', text: 'Your agent can read these events for your Brief. If it uses a cloud model, the event details it reads are sent to the cloud.' },
    { value: 'none', label: 'Keep private', text: `Counterphase won’t ask your agent to read these events or use them in your Brief. ${NO_LOCK}` },
  ],
};
export const isAccountAnswer = (value) => value === 'agent' || value === 'none';
