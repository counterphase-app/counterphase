/**
 * Local people identities: email addresses, social accounts (service + server + stable ID where available)
 * and publication bylines. Identities stay separate and are never matched by name alone.
 * Mailing lists, shared inboxes, automated senders and agents are sources, not people.
 */
import { cleanLine } from '../../text.mjs';

const EMAIL_RE = /^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/;
const ANGLE_EMAIL_RE = /^(.*?)\s*<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>\s*$/;

const AUTOMATED_LOCAL = new Set([
  'noreply', 'no-reply', 'no_reply', 'donotreply', 'do-not-reply', 'do_not_reply',
  'mailer-daemon', 'mailer_daemon', 'daemon', 'postmaster', 'hostmaster', 'webmaster',
  'bounce', 'bounces', 'auto', 'automated', 'autoreply', 'auto-reply', 'auto_reply',
  'notifications', 'notification', 'notify', 'notifier', 'alerts', 'alert', 'updates', 'update',
  'digest', 'system', 'sysadmin', 'robot', 'bot', 'calendar-notification', 'calendar',
  'agent', 'assistant', 'ai', 'claude', 'codex',
]);

const SHARED_INBOX_LOCAL = new Set([
  'info', 'hello', 'hi', 'contact', 'support', 'help', 'helpdesk', 'service', 'customerservice',
  'customer-service', 'sales', 'billing', 'invoice', 'invoices', 'finance', 'accounts', 'accounting',
  'admin', 'administrator', 'team', 'staff', 'office', 'reception', 'press', 'media', 'pr',
  'news', 'newsletter', 'newsletters', 'editorial', 'editors', 'editor', 'newsroom',
  'jobs', 'careers', 'hr', 'recruiting', 'recruitment', 'legal', 'security', 'privacy', 'abuse',
  'feedback', 'orders', 'order', 'shipping', 'tracking', 'bookings', 'booking', 'reservations',
  'enquiries', 'inquiries', 'list', 'lists', 'listserv', 'members', 'community', 'events', 'marketing',
  'hello-team', 'all', 'everyone',
]);

const AUTOMATED_LOCAL_RE = /(?:^|[-_.+])(?:no[-_]?reply|do[-_]?not[-_]?reply|mailer[-_]?daemon|bounce|bounces|auto[-_]?reply|automated|notifications?|alerts?|digest|newsletter|listserv|bot)(?:$|[-_.+])/;

const BULK_DOMAIN_RE = /^(?:lists?|listserv|bounce|bounces|noreply|notifications?|alerts?|mailchimp|sendgrid|mg)\.|(?:^|\.)(?:googlegroups\.com|groups\.io|list-manage\.com|sendgrid\.net|amazonses\.com|mailgun\.org|postmarkapp\.com|rsgsv\.net|mcsv\.net)$/;

const BULK_PRECEDENCE = new Set(['bulk', 'list', 'junk', 'auto_reply', 'auto-reply']);

/** Two people, an office or an address is nobody in particular. */
const SEVERAL_BYLINE_RE = /[,;/|&+]|\s(?:and|und|en|et|y|e|with|mit|met|avec)\s/iu;
const OFFICE_BYLINE_RE = /^(?:admin|administrator|editors?|editorial|editorial team|staff|staff writers?|team|the team|newsroom|news desk|press|press office|webmaster|guest|guest author|guest post|contributors?|author|unknown|anonymous|redaktion|redactie|redaction|redazione|redaccion|bot|automated|agent|assistant)$/;

export const plainName = (text) =>
  String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const cleanHost = (value) =>
  String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');

/**
 * @typedef {{ kind: 'email', key: string, address: string, label: string }} EmailIdentity
 * @typedef {{ kind: 'social', key: string, service: string, server: string, stableId: string, handle: string, label: string }} SocialIdentity
 * @typedef {{ kind: 'byline', key: string, source: string, sourceLabel: string, name: string, label: string }} BylineIdentity
 * @typedef {EmailIdentity | SocialIdentity | BylineIdentity} Identity
 */

/**
 * Normalise an identity input into a canonical, separate identity object.
 * Never merges different identity kinds or different sources.
 * @param {any} input
 * @returns {Identity | null}
 */
export function normalizeIdentity(input) {
  if (!input) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const angle = ANGLE_EMAIL_RE.exec(trimmed);
    if (angle) return normalizeIdentity({ kind: 'email', address: angle[2], label: angle[1].replace(/^["']|["']$/g, '').trim() });
    if (EMAIL_RE.test(trimmed)) return normalizeIdentity({ kind: 'email', address: trimmed });
    return null;
  }
  if (typeof input !== 'object') return null;

  const kind = String(input.kind || '').trim().toLowerCase();
  if (kind === 'email') {
    let rawAddress = String(input.address || '').trim();
    let label = cleanLine(input.label || input.displayName || input.name || '', 100);
    const angle = ANGLE_EMAIL_RE.exec(rawAddress);
    if (angle) {
      rawAddress = angle[2].trim();
      if (!label) label = cleanLine(angle[1].replace(/^["']|["']$/g, ''), 100);
    }
    const address = rawAddress.toLowerCase();
    if (!EMAIL_RE.test(address)) return null;
    return { kind: 'email', key: `email:${address}`, address, label: label || address };
  }

  if (kind === 'social') {
    const service = String(input.service || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (!service) return null;
    let server = cleanHost(input.server || '');
    const stableId = cleanLine(String(input.stableId || ''), 160);
    let handle = cleanLine(String(input.handle || ''), 160).replace(/^@+/, '').toLowerCase();
    // Handle written as user@server (e.g. Mastodon)
    if (!server && handle.includes('@')) {
      const [local, host] = handle.split('@');
      handle = local;
      server = cleanHost(host);
    }
    if (!stableId && !handle) return null;
    const key = stableId
      ? `social:${service}:${server}:${stableId}`
      : `social:${service}:${server}:@${handle}`;
    const shownHandle = handle ? `@${handle}${server && !handle.includes(server) ? `@${server}` : ''}` : stableId;
    const label = cleanLine(input.label || input.displayName || input.name || '', 100) || shownHandle;
    return { kind: 'social', key, service, server, stableId, handle, label };
  }

  if (kind === 'byline') {
    const source = cleanLine(String(input.source || ''), 400).toLowerCase();
    const rawName = cleanLine(String(input.name || input.label || '').replace(/^\s*(?:by|von|door|par)\s+/i, ''), 100);
    const keyName = plainName(rawName);
    if (!source || !keyName || rawName.length > 60) return null;
    const sourceLabel = cleanLine(String(input.sourceLabel || ''), 100);
    return {
      kind: 'byline',
      key: `byline:${source}:${keyName}`,
      source,
      sourceLabel,
      name: rawName,
      label: rawName,
    };
  }

  return null;
}

/**
 * Lists, shared inboxes, automated senders and agents are sources, not people.
 * @param {Identity | null} identity
 * @param {Record<string, any>} [options]
 * @returns {{ isSource: boolean, reason?: string }}
 */
export function isSourceNotPerson(identity, options = {}) {
  if (!identity) return { isSource: true, reason: 'invalid_identity' };
  if (options.isSource) return { isSource: true, reason: 'source' };
  if (options.isAgent || options.by === 'agent') return { isSource: true, reason: 'agent' };
  if (options.isList || options.listId) return { isSource: true, reason: 'list' };
  if (options.isSharedInbox) return { isSource: true, reason: 'shared_inbox' };
  if (options.isAutomated || options.autoSubmitted || options.isBot) return { isSource: true, reason: 'automated' };
  if (options.isBulk) return { isSource: true, reason: 'bulk' };
  const prec = String(options.precedence || '').trim().toLowerCase();
  if (prec && BULK_PRECEDENCE.has(prec)) return { isSource: true, reason: 'bulk' };

  if (identity.kind === 'email') {
    const [local, domain = ''] = identity.address.split('@');
    const baseLocal = local.split('+')[0];
    if (AUTOMATED_LOCAL.has(baseLocal) || AUTOMATED_LOCAL_RE.test(baseLocal)) return { isSource: true, reason: 'automated' };
    if (SHARED_INBOX_LOCAL.has(baseLocal)) return { isSource: true, reason: 'shared_inbox' };
    if (BULK_DOMAIN_RE.test(domain)) return { isSource: true, reason: 'list' };
    return { isSource: false };
  }

  if (identity.kind === 'social') {
    const handle = identity.handle || '';
    if (/(?:^|[-_.])(?:bot|automated|noreply|alerts?)$/.test(handle) && options.isBot !== false) {
      if (handle === 'bot' || /[-_.]bot$/.test(handle) || /noreply/.test(handle)) return { isSource: true, reason: 'automated' };
    }
    return { isSource: false };
  }

  if (identity.kind === 'byline') {
    const key = plainName(identity.name);
    if (!key || /@|:\/\/|\bwww\.|\.[a-z]{2,}$/i.test(identity.name) || SEVERAL_BYLINE_RE.test(` ${identity.name} `)) {
      return { isSource: true, reason: 'source' };
    }
    if (OFFICE_BYLINE_RE.test(key)) return { isSource: true, reason: 'shared_inbox' };
    if (identity.sourceLabel && plainName(identity.sourceLabel) === key) return { isSource: true, reason: 'source' };
    return { isSource: false };
  }

  return { isSource: false };
}

/**
 * Human-readable description of an identity for the person-only People page.
 * @param {Identity} identity
 */
export function describeIdentity(identity) {
  if (identity.kind === 'email') return identity.address;
  if (identity.kind === 'social') {
    const handle = identity.handle ? `@${identity.handle}${identity.server && !identity.handle.includes(identity.server) ? `@${identity.server}` : ''}` : identity.stableId;
    const service = identity.service ? identity.service.charAt(0).toUpperCase() + identity.service.slice(1) : 'Social';
    return `${handle} (${service})`;
  }
  if (identity.kind === 'byline') {
    return identity.sourceLabel ? `${identity.name} · ${identity.sourceLabel}` : `${identity.name} (${identity.source})`;
  }
  return identity.key;
}
