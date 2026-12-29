/**
 * Canonical field projection & allowlists for everything an AI may read about an item:
 * mail sorting prompts, Ask tool responses and MCP/plugin item exports.
 *
 * Every function here is fail-closed: fields that are not explicitly allowed are dropped,
 * unknown permissions are treated as private, and URLs must be http(s).
 */
import { safeHttpUrl } from '../../text.mjs';
import { isSignInLinkMail, rememberSignInCode, signInCodeOf, withoutSignInSecrets } from '../../sign-in-codes.mjs';

/** Characters a person cannot see but a model can read. */
const INVISIBLE_RE = /[­​⁠-⁤\u{E0000}-\u{E007F}]/gu;
const FILE_LINK_RE = /file:\/\/\S+/giu;
const HTTP_LINK_RE = /https?:\/\/\S+/giu;
const CID_LINK_RE = /cid:\S+/giu;
const MAC_PATH_RE = /\/Users\/\S+/gu;
const WINDOWS_PATH_RE = /[A-Za-z]:\\\S+/gu;

/** What a mail sorting prompt may contain, by default. */
export const DEFAULT_FIELD_POLICY = Object.freeze({
  sender: true,
  subject: true,
  excerptLines: 2,
  excerptChars: 400,
  includeEarlier: false,
  includeAttachments: false,
  includeFileLinks: false,
  includeHiddenMetadata: false,
});

const RELATIONSHIP_ENUMS = new Set(['often', 'sometimes', 'rare']);
const LEVEL_ENUMS = new Set(['high', 'medium', 'low']);

const stripInvisible = (value) => String(value ?? '').replace(INVISIBLE_RE, '');

/** Strip invisible Unicode and `file://` links from a public string. */
export const stripInvisibleAndFileLinks = (value) => String(value ?? '').replace(INVISIBLE_RE, '').replace(FILE_LINK_RE, '');

/** The text of an article for an AI: without what a person cannot see, file links and addresses. */
export const cleanArticleText = (value) => stripInvisibleAndFileLinks(value).replace(/https?:\/\/\S+/gi, '').trim();
/** The text a feed sent with an item: the same, and without a link list some feeds send in place of text. */
export const cleanFeedText = (value) => cleanArticleText(value).replace(/(?:^|\s)Article URL:\s*Comments URL:[\s\S]*$|(?:^|\n)Comments URL:[\s\S]*$|^Comments$/giu, '').trim();

/**
 * Validate and clamp a field policy. Never widens what `DEFAULT_FIELD_POLICY` allows:
 * attachments, file links and hidden metadata are always off, and `includeEarlier` must be
 * explicitly boolean true.
 * @param {unknown} [input]
 * @returns {ReturnType<typeof Object.freeze> | { sender: boolean, subject: boolean, excerptLines: number, excerptChars: number, includeEarlier: boolean, includeAttachments: false, includeFileLinks: false, includeHiddenMetadata: false }}
 */
export function normalizeFieldPolicy(input) {
  const source = input && typeof input === 'object' ? input : {};
  const sender = typeof source.sender === 'boolean' ? source.sender : true;
  const subject = typeof source.subject === 'boolean' ? source.subject : true;
  const excerptLines = Number.isInteger(source.excerptLines) ? Math.max(0, Math.min(20, source.excerptLines)) : 2;
  const excerptChars = Number.isInteger(source.excerptChars) ? Math.max(0, Math.min(1800, source.excerptChars)) : 400;
  return {
    sender,
    subject,
    excerptLines,
    excerptChars,
    includeEarlier: source.includeEarlier === true,
    includeAttachments: false,
    includeFileLinks: false,
    includeHiddenMetadata: false,
  };
}

const PERMITTED = new Set(['allowed', 'agent', 'public', 'open', true]);

/**
 * Fail-closed projection gate. An unknown permission is excluded, and private / No-AI items
 * never pass. When `door` or `store.privacy` is provided it is checked again.
 * @param {any} item
 * @param {{ door?: any, store?: any }} [options]
 */
export function isPermittedForProjection(item, { door, store } = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.private === true || item.isPrivate === true || item.noAi === true) return false;
  if (item.ai === 'none' || item.ai === 'no-ai') return false;
  if (store?.privacy) {
    if (item.id && store.privacy.isPrivate?.(item.id)) return false;
    if (item.sourceId && !store.privacy.isSourceOpen?.(item.sourceId)) return false;
  }
  if (door && item.id && !door.getItem?.(item.id)) return false;
  if (item.permission !== undefined && !PERMITTED.has(item.permission)) return false;
  return true;
}

/** Up to three words such as a weekday, then a date: "lun. 4 janv.", "04.01.2027", "4 de jan.". */
const DATE_START = String.raw`(?:[\p{L}.,-]+\s+){0,3}\d{1,4}(?:[./-]\d|er\s|\.?\s+(?:de\s+)?\p{L}{3})`;
/** Who wrote, where the name comes after the verb: an address, or words that each start as a name does. */
const WRITER = String.raw`(?:[^:]*<[^<>\s]+@[^<>\s]+>|["“„']?\p{Lu}[^\s:]*(?:\s+(?:\p{Lu}[^\s:]*|von|van|der|den|de|zu|ten|ter)){0,5})`;
/** The line above an earlier message, in languages other than English. */
const REPLY_HEADERS = [
  String.raw`Le\s+${DATE_START}.*\sa\s+écrit`,
  String.raw`Am\s+${DATE_START}.*\sschrieb\s+${WRITER}`,
  String.raw`El\s+${DATE_START}.*\sescribió`,
  String.raw`Il\s+${DATE_START}.*\sha\s+scritto`,
  String.raw`Op\s+${DATE_START}.*\s(?:schreef\s+${WRITER}|heeft\s.+\shet\s+volgende\s+geschreven)`,
  String.raw`(?:Em|No\s+dia|A)\s+${DATE_START}.*\sescreveu`,
].map((form) => new RegExp(`^${form}\\s*:$`, 'u'));
const TIME_OR_ADDRESS_RE = /\b\d{1,2}\s?[:h]\s?\d{2}\b|\S@\S/u;
const SENTENCE_BREAK_RE = /[!?]\s|\p{Ll}{4}\.\s+\p{Lu}/u;

/**
 * Whether an earlier message starts at this line. The header has a date with a time or an address, and nothing after its
 * colon, so that a sentence with the same words stays. It can be wrapped over two lines.
 * @param {string[]} lines @param {number} index
 */
function startsEarlierMessage(lines, index) {
  const first = lines[index].trim();
  const before = lines[index - 1]?.trim() || '';
  // The line above is full and its sentence goes on here: this is body text that was wrapped.
  if (before.length >= 60 && !/[.!?…:;)]$/u.test(before)) return false;
  const next = lines[index + 1]?.trim() || '';
  const isHeader = (text) => text.length <= 400 && REPLY_HEADERS.some((form) => form.test(text)) && TIME_OR_ADDRESS_RE.test(text) && !SENTENCE_BREAK_RE.test(text);
  return isHeader(first) || Boolean(next) && !/[.!?:]$/u.test(first) && isHeader(`${first} ${next}`);
}

/**
 * Remove quoted reply history, signatures, invisible characters, URLs and local file paths.
 * @param {string} [rawText]
 * @param {{ isIssue?: boolean }} [options]   An issue of a newsletter answers nobody and has no signature: its quotations
 *   and dividing lines are part of what was written, so no line is taken out.
 */
export function stripQuotedAndSignatures(rawText = '', { isIssue = false } = {}) {
  if (typeof rawText !== 'string' || !rawText) return '';
  const text = String(rawText)
    .replace(INVISIBLE_RE, '')
    .replace(HTTP_LINK_RE, '')
    .replace(FILE_LINK_RE, '')
    .replace(CID_LINK_RE, '')
    .replace(MAC_PATH_RE, '')
    .replace(WINDOWS_PATH_RE, '');
  if (isIssue) return text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const kept = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    // A signature ends the new text: everything after it is dropped.
    if (/^--\s*$/.test(line)) break;
    if (/^_{3,}$/.test(line)) break;
    if (/^Sent from my (iPhone|iPad|Android|Mobile)/i.test(trimmed)) break;
    if (/^Get Outlook for /i.test(trimmed)) break;
    // Quoted reply history is dropped, line by line.
    if (/^>/.test(trimmed)) continue;
    if (/^On .+ wrote:$/i.test(trimmed) || startsEarlierMessage(lines, index)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(trimmed)) break;
    if (/^From:\s+.+/i.test(trimmed)) continue;
    if (/^Sent:\s+.+/i.test(trimmed)) continue;
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * A short plain-text excerpt for an AI: at most `maxLines` non-empty lines, clipped to `maxChars`.
 * @param {string} [rawText]
 * @param {{ maxLines?: number, maxChars?: number }} [options]
 */
export function projectPlainExcerpt(rawText, { maxLines = 2, maxChars = 400 } = {}) {
  if (!Number.isInteger(maxLines) || maxLines <= 0 || !Number.isInteger(maxChars) || maxChars <= 0) return '';
  const lines = stripQuotedAndSignatures(rawText).split('\n').map((one) => one.trim()).filter(Boolean);
  const text = lines.slice(0, maxLines).join('\n');
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, '');
}

const safeReadRatio = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of ['read', 'finished', 'avgRatio']) {
    if (Number.isFinite(value[key])) out[key] = value[key];
  }
  if (typeof value.level === 'string' && LEVEL_ENUMS.has(value.level)) out.level = value.level;
  return Object.keys(out).length ? out : null;
};

const safeRelationship = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of ['important', 'family', 'notImportant']) {
    if (typeof value[key] === 'boolean') out[key] = value[key];
  }
  if (typeof value.replyFrequency === 'string' && RELATIONSHIP_ENUMS.has(value.replyFrequency)) out.replyFrequency = value.replyFrequency;
  return Object.keys(out).length ? out : null;
};

/**
 * Project one mail into the strict allowlist shape used by sorting prompts.
 * @param {any} mail
 * @param {ReturnType<typeof normalizeFieldPolicy>} [policy]
 * @param {{ startOf?: (text: string) => string }} [options]   Where the excerpt starts from, after sign-in secrets are out
 */
export function projectMailForSorting(mail, policy = DEFAULT_FIELD_POLICY, { startOf = (text) => text } = {}) {
  const p = normalizeFieldPolicy(policy);
  const source = mail && typeof mail === 'object' ? mail : {};
  const out = {};
  // A sign-in code is never sent: it is found here, without a model, and taken out of subject and text.
  const code = signInCodeOf({ subject: source.title, text: source.body || source.text || source.excerpt || '' });
  if (code) rememberSignInCode(code.code);
  if (p.sender) out.from = stripInvisible(source.from);
  const isLinkMail = isSignInLinkMail({ subject: source.title, text: source.body || source.text || source.excerpt || '' });
  if (p.subject) out.title = withoutSignInSecrets(stripInvisible(source.title), isLinkMail);
  if (Number.isFinite(source.at)) out.at = source.at;
  // Taken out of the whole text first: a cut could otherwise leave half an address that no longer reads as one.
  out.text = projectPlainExcerpt(startOf(withoutSignInSecrets(source.body || source.text || source.excerpt || '', isLinkMail)), { maxLines: p.excerptLines, maxChars: p.excerptChars });
  if (source.isBulk === true) out.isBulk = true;
  if (source.isAutomated === true) out.isAutomated = true;
  if (['first', 'occasional', 'frequent'].includes(source.senderVolume)) out.senderVolume = source.senderVolume;
  const readRatio = safeReadRatio(source.readRatio);
  if (readRatio) out.readRatio = readRatio;
  const relationship = safeRelationship(source.relationship);
  if (relationship) out.relationship = relationship;
  // A flag only: a person answered the person's own mail. What the person wrote is not sent.
  if (source.answersYou === true) out.answersYou = true;
  if (p.includeEarlier && Array.isArray(source.earlier)) {
    const earlier = source.earlier.map((entry) => {
      const value = typeof entry === 'string' ? entry : entry?.body || entry?.text || entry?.excerpt || '';
      return projectPlainExcerpt(value, { maxLines: p.excerptLines, maxChars: p.excerptChars });
    }).filter((text) => text.length > 0);
    if (earlier.length) out.earlier = earlier;
  }
  return out;
}

export const ALLOWED_EXTRA_KEYS = Object.freeze([
  'startsAt', 'endsAt', 'allDay', 'location', 'calendar', 'duration', 'durationSeconds',
  'episode', 'season', 'channel', 'feedTitle', 'wordCount', 'readingMinutes', 'language',
  'status', 'kind', 'lane', 'group', 'category',
]);

export const ALLOWED_MEDIA_KEYS = Object.freeze([
  'type', 'kind', 'url', 'audioUrl', 'videoUrl', 'imageUrl', 'thumbnail', 'poster',
  'duration', 'width', 'height', 'alt', 'mimeType',
]);

const MEDIA_URL_KEYS = new Set(['url', 'audioUrl', 'videoUrl', 'imageUrl', 'thumbnail', 'poster']);
const isPlainValue = (value) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null;

/**
 * Nested allowlist for the public `extra` of an item.
 * @param {any} extra
 */
export function projectExtra(extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return {};
  const out = {};
  for (const key of ALLOWED_EXTRA_KEYS) {
    if (key in extra && isPlainValue(extra[key])) out[key] = extra[key];
  }
  return out;
}

/**
 * Nested allowlist for the public `media` of an item. URL fields must be http(s), never
 * `file://`, `data:`, or a local path.
 * @param {any} media
 */
export function projectMedia(media) {
  if (!media || typeof media !== 'object' || Array.isArray(media)) return {};
  const out = {};
  for (const key of ALLOWED_MEDIA_KEYS) {
    if (!(key in media)) continue;
    const value = media[key];
    if (MEDIA_URL_KEYS.has(key)) {
      const url = safeHttpUrl(value);
      if (url) out[key] = url;
    } else if (isPlainValue(value)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Project a public item for an agent (Ask / MCP / plugin exports). Returns `null` when the
 * item must not be projected at all.
 * @param {any} item
 * @param {{ door?: any, store?: any, includeBody?: boolean }} [options]
 */
export function projectItemForAgent(item, { door, store, includeBody = false } = {}) {
  if (!isPermittedForProjection(item, { door, store })) return null;
  const out = {};
  if (typeof item.id === 'string' || typeof item.id === 'number') out.id = item.id;
  if (typeof item.kind === 'string') out.kind = item.kind;
  if (typeof item.title === 'string') out.title = stripInvisible(item.title);
  if (typeof item.author === 'string') out.author = stripInvisible(item.author);
  if (typeof item.sourceLabel === 'string') out.sourceLabel = stripInvisible(item.sourceLabel);
  const sourceUrl = safeHttpUrl(item.sourceUrl);
  if (sourceUrl) out.sourceUrl = sourceUrl;
  if (Number.isFinite(item.publishedAt)) out.publishedAt = item.publishedAt;
  if (typeof item.timestampLabel === 'string') out.timestampLabel = stripInvisible(item.timestampLabel);
  if (typeof item.status === 'string') out.status = item.status;
  for (const key of ['read', 'saved', 'pinned']) {
    if (typeof item[key] === 'boolean') out[key] = item[key];
  }
  const brief = (typeof item.addedToBrief === 'boolean' && item.addedToBrief)
    || (typeof item.addedToBrief === 'string' && item.addedToBrief)
    || (typeof item.briefDay === 'string' && item.briefDay);
  if (brief) out.addedToBrief = brief;
  if (typeof item.excerpt === 'string' && item.excerpt) out.excerpt = stripInvisibleAndFileLinks(item.excerpt);
  if (typeof item.userNote === 'string' && item.userNote) out.userNote = stripInvisibleAndFileLinks(item.userNote);
  const extra = projectExtra(item.extra);
  if (Object.keys(extra).length) out.extra = extra;
  const media = projectMedia(item.media);
  if (Object.keys(media).length) out.media = media;
  if (includeBody && typeof item.body === 'string') out.body = stripInvisibleAndFileLinks(item.body);
  return out;
}

/**
 * A purely synthetic preview of the projection, with no real user data. Deterministic for the
 * same policy, so tests and the UI can show exactly which fields an AI would receive.
 * @param {ReturnType<typeof normalizeFieldPolicy>} [policy]
 */
export function previewFieldProjection(policy = DEFAULT_FIELD_POLICY) {
  const normalized = normalizeFieldPolicy(policy);
  const syntheticMail = {
    from: 'Synthetic Sender <sender@example.test>',
    title: 'Synthetic mail subject',
    at: 1_700_000_000_000,
    body: 'Synthetic first line.\nSynthetic second line.\n> Synthetic quoted line.\n-- \nSynthetic signature',
    isBulk: true,
    readRatio: { read: 3, finished: 4, avgRatio: 0.75, level: 'high' },
    relationship: { important: true, family: false, notImportant: false, replyFrequency: 'often' },
    earlier: ['Synthetic earlier text.'],
  };
  const syntheticItem = {
    id: 'synthetic-item',
    kind: 'reading',
    title: 'Synthetic item title',
    author: 'Synthetic Author',
    sourceLabel: 'Synthetic Source',
    sourceUrl: 'https://example.test/item',
    publishedAt: 1_700_000_000_000,
    timestampLabel: 'Synthetic when',
    status: 'active',
    read: false,
    saved: false,
    pinned: false,
    excerpt: 'Synthetic excerpt.',
    userNote: 'Synthetic note.',
    extra: { startsAt: 1_700_000_000_000, location: 'Synthetic location', secretToken: 'never' },
    media: { thumbnail: 'https://example.test/thumb.jpg', localPath: '/Users/example/never' },
  };
  return {
    policy: normalized,
    sorting: {
      fields: [
        'n',
        ...(normalized.sender ? ['from'] : []),
        ...(normalized.subject ? ['subject'] : []),
        'received',
        'bulk',
        'readRatio',
        'relationship',
        'text',
        ...(normalized.includeEarlier ? ['earlier'] : []),
      ],
      example: projectMailForSorting(syntheticMail, normalized),
    },
    intelligence: {
      fields: ['id', 'kind', 'title', 'author', 'sourceLabel', 'sourceUrl', 'publishedAt', 'timestampLabel', 'status', 'read', 'saved', 'pinned', 'addedToBrief', 'excerpt', 'userNote', 'extra', 'media'],
      example: projectItemForAgent(syntheticItem),
    },
  };
}
