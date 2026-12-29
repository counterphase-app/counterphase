/**
 * Pure people-signal mapping for feed/social reading and account follows.
 *
 * - Maps a public item plus a visit into a `read-post` evidence instruction.
 * - Maps a followed account (Mastodon/Bluesky `Account`, or a bare X handle) into a
 *   `follow` starting-signal instruction.
 *
 * No IO, no model, no store and no social posting. Everything here is derived locally
 * from the person's own visits and account-follow actions; agents and Ask never reach it.
 */
import { judgeVisit } from '../ai/learning.mjs';
import { extractItemAuthorIdentity } from './feed-lift.mjs';
import { isSourceNotPerson, normalizeIdentity } from './identities.mjs';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const NOT_FEED_KINDS = new Set(['mail', 'event', 'note']);

/**
 * Map a public feed/social item and a visit into a `read-post` evidence instruction.
 *
 * Returns null for private / No AI items, mail/events/notes, unknown authors, or visits
 * that only glanced/left (pane open and autoplay without a person's play earn zero).
 *
 * @param {any} item
 * @param {any} visit
 * @param {Record<string, any>} [opts]
 * @returns {{ identity: any, kind: 'read-post', opts: Record<string, any> } | null}
 */
export function visitSignal(item, visit, opts = {}) {
  if (!item) return null;
  if (item.private || item.noAi) return null;
  if (opts.isPrivate === true || opts.accountAi === 'none') return null;
  if (NOT_FEED_KINDS.has(item.kind)) return null;

  const sourceKey = item.sourceId || item.feedUrl || '';
  const identity = extractItemAuthorIdentity(item, sourceKey);
  if (!identity) return null;

  // Reading/Listening/Watching ratios, judged by the existing `judgeVisit` rules:
  // media needs playedRatio >= readShare (0.3); reading/social needs focus text seen
  // with readRatio/seenRatio >= readShare. 'left' / 'glanced' / null earn nothing.
  const verdict = judgeVisit(visit, item);
  if (verdict !== 'read' && verdict !== 'finished') return null;

  const signalOpts = {
    place: 'feed',
    sourceId: sourceKey,
    itemId: item.id,
    refId: item.id,
  };
  if (Array.isArray(item.threadIds) && item.threadIds.length) signalOpts.threadIds = item.threadIds;
  if (typeof item.folder === 'string' && item.folder) signalOpts.folder = item.folder;

  return { identity, kind: 'read-post', opts: signalOpts };
}

/**
 * Map a real account-follow action into a `follow` starting-signal instruction.
 *
 * Mastodon/Bluesky accounts are keyed by their handle (the server is derived from the
 * handle) so a followed account resolves to the same social identity that
 * `extractItemAuthorIdentity` derives from shipped feed items (`extra.network` +
 * `extra.handle`), which never carry the numeric account id or Bluesky DID. X follows use
 * a bare handle with service `x`.
 *
 * @param {any} account   A Mastodon/Bluesky `Account` object, or a bare X handle (string).
 * @param {{ via?: 'mastodon' | 'bluesky' | 'x' }} [options]
 * @returns {{ identity: any, opts: Record<string, any> } | null}
 */
export function followIdentity(account, { via } = {}) {
  if (via === 'x' || typeof account === 'string') {
    const handle = typeof account === 'string' ? account.trim().replace(/^@+/, '') : '';
    if (!handle) return null;
    const identity = normalizeIdentity({
      kind: 'social',
      service: 'x',
      server: '',
      stableId: '',
      handle,
      label: `@${handle}`,
    });
    if (!identity || isSourceNotPerson(identity).isSource) return null;
    return { identity, opts: { place: 'feed', sourceId: 'social:x:favourites' } };
  }

  if (!isRecord(account)) return null;
  const service = String(account.type || via || '').trim().toLowerCase();
  if (service !== 'mastodon' && service !== 'bluesky') return null;
  const handle = typeof account.handle === 'string' ? account.handle : '';
  if (!handle) return null;

  const identity = normalizeIdentity({
    kind: 'social',
    service,
    server: '',
    stableId: '',
    handle,
    label: account.title || handle,
  });
  if (!identity || isSourceNotPerson(identity).isSource) return null;
  return { identity, opts: { place: 'feed', sourceId: account.id || '' } };
}
