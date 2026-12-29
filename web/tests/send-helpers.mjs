/** What the tests for writing and sending share: a mailbox and a pretend mail server on this computer. Invented mail only. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

import { fakeCredentials, message, startImap, startModule, tempDir, until, USER, PASSWORD } from './server-mail-helpers.mjs';
import { startSmtp } from './smtp-server.mjs';

export const ODILE = 'Odile Farrow <odile@farrow.example>';
export const letter = (subject, headers = {}, body = 'Shall we take the boat on Saturday?\r\n\r\nOdile') => message({
  From: ODILE, To: `Ada <${USER}>`, Subject: subject, 'Message-ID': `<${subject.replaceAll(' ', '-').toLowerCase()}@farrow.example>`, Date: 'Sun, 13 Dec 2026 09:00:00 +0000', ...headers,
}, body);
/** The time is real, because timers are. */
export const realClock = () => ({ ahead: 0, get at() { return Date.now() + this.ahead; } });
const recent = (minutes = 60) => {
  const at = new Date(Date.now() - minutes * 60_000);
  return `${String(at.getUTCDate()).padStart(2, '0')}-${at.toUTCString().slice(8, 11)}-${at.getUTCFullYear()} ${at.toISOString().slice(11, 19)} +0000`;
};
export const FAST = { undoMs: 30, looksMs: [0, 40], copiesMs: [10, 40, 40, 40, 40], sureMs: 200, lastMs: 300, smtpOptions: { plainLoopback: true, answerMs: 2000, acceptMs: 2000 } };

/** One connected account with mail, and everything a test needs to write and send. */
export async function startWriting(t, { inbox = [letter('Boat trip')], sent = [], folders = { Sent: { mark: '\\Sent' }, Drafts: { mark: '\\Drafts' }, Archive: { mark: '\\Archive' } }, writing = {}, smtp: smtpOptions, dataDir, credentials = fakeCredentials(), modules = [], clock = realClock(), connect = true } = {}) {
  const smtp = await startSmtp(t, smtpOptions);
  const messages = (list) => list.map((raw, index) => ({ uid: index + 1, raw, at: recent(60 - index) }));
  const imap = await startImap(t, { messages: messages(inbox), folders: { ...folders, ...(folders.Sent ? { Sent: { ...folders.Sent, messages: messages(sent) } } : {}) } });
  dataDir ||= await tempDir(t);
  const open = (more = {}) => startModule(t, { dataDir, credentials, clock, modules, writing: { ...FAST, ...writing, ...more } });
  const mail = await open();
  if (connect) {
    await mail.call('accounts', { type: 'mail', address: USER, host: '127.0.0.1', port: imap.port, password: PASSWORD, smtpHost: smtpOptions?.key ? 'localhost' : '127.0.0.1', smtpPort: smtp.port, ai: 'none' });
    await until(async () => (await mail.call('accounts')).accounts.every(({ state }) => state === 'ok') && mail.items().length >= inbox.length && imap.commands.some((one) => one.includes('"Sent"') || !folders.Sent), 'the first reading');
  }
  return { mail, imap, smtp, dataDir, credentials, clock, open, ...helpersFor(mail) };
}

export function helpersFor(mail) {
  const stateOf = async (id) => (await mail.call(`draft?id=${id}`)).draft;
  return {
    stateOf,
    /** A new mail with these fields. */
    async write(fields = {}) {
      const { draft } = await mail.call('draft', {});
      return (await mail.call('draft/save', { id: draft.id, version: draft.version, to: 'odile@farrow.example', subject: 'Saturday', text: 'See you at nine.', ...fields })).draft;
    },
    send: async ({ id, version }, more = {}) => (await mail.call('send', { id, version, ...more })).draft,
    reaches: (id, ...states) => until(async () => states.includes((await stateOf(id).catch(() => ({}))).state), `${id} to be ${states.join(' or ')}`),
  };
}
export const inSent = (imap) => imap.folders.Sent?.messages.map(({ raw }) => raw.toString()) || [];
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Made for one test, with a key that nobody else has. */
export async function certificate(t, name = 'localhost') {
  const dir = await tempDir(t);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`, '-keyout', `${dir}/key`, '-out', `${dir}/cert`], { stdio: 'ignore' });
  return { key: await fs.readFile(`${dir}/key`, 'utf8'), cert: await fs.readFile(`${dir}/cert`, 'utf8') };
}
