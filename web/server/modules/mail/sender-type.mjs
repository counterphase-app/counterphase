/**
 * What the page needs to group mail by type, from rules alone: no model, no lookup outside this computer. It is only for
 * the person's own page, also for private mail, and is not in AGENT_MAIL_FIELDS, so it never reaches an agent or a model.
 */
import { isSourceNotPerson, normalizeIdentity } from '../people/identities.mjs';
import { effectiveSenderKey } from './classify.mjs';

/** Words in a sender's name that say it is an organisation, not somebody. */
const ORGANISATION_RE = /(?<!\p{L})(?:club|school|academy|college|university|nursery|library|museum|theatre|clinic|surgery|hospital|dental|pharmacy|council|association|society|foundation|trust|charity|church|parish|committee|federation|league|institute|department|ministry|embassy|bank|insurance|services?|office|reception|support|team|shop|store|ltd|limited|inc|llc|plc|gmbh|sàrl|sarl|école|ecole|collège|lycée|crèche|mairie|commune|bibliothèque|musée|clinique|hôpital|cabinet|banque|assurances?|verein|schule|gemeinde|bibliothek|spital|krankenhaus|praxis|versicherung|escuela|colegio|asociación|ayuntamiento|biblioteca|scuola|associazione|comune)(?!\p{L})/iu;
const DESK_LOCAL_RE = /^(?:desk|front[-_.]?desk|lessons|bookings?|secretary|secretariat|secr[ée]tariat|membership|admissions|parents|pay|payroll|post|mail|enquiry|enquiries|kontakt|sekretariat|accueil|segreteria|secretaria|shop|store|care|customer[-_.]?(?:care|service|support)|welcome)$/i;
const compact = (text) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** `person`, `desk` (an organisation that somebody can answer from) or `robot`. @param {{ name?: string, address?: string }} from */
export function senderTypeOf({ name = '', address = '' }) {
  const key = effectiveSenderKey(address);
  const { isSource, reason } = isSourceNotPerson(normalizeIdentity({ kind: 'email', address: key }));
  if (isSource) return reason === 'shared_inbox' ? 'desk' : 'robot';
  const [local, domain = ''] = key.split('@');
  if (ORGANISATION_RE.test(name) || DESK_LOCAL_RE.test(local.split('+')[0])) return 'desk';
  // "East Pool" at eastpool.example writes as its domain. A person's own domain has only a part of their name.
  const shown = compact(name);
  return shown.length > 3 && domain.split('.').some((label) => compact(label) === shown) ? 'desk' : 'person';
}

/**
 * @param {any} item
 * @param {{ isSignIn: boolean, conversation: { role?: string }[], correspondents: Set<string> }} known   `isSignIn` is only whether it has a code, never the code
 * @returns {{ senderType: 'person' | 'desk' | 'robot', youWrote?: true, isSignIn?: true }}
 */
export function typeFacts(item, { isSignIn, conversation, correspondents }) {
  const author = String(item.author || '');
  const angle = /^(.*?)\s*<([^<>]+)>\s*$/.exec(author);
  const address = (angle ? angle[2] : author).trim().toLowerCase();
  const youWrote = correspondents.has(address) || conversation.some(({ role }) => role === 'sent');
  return { senderType: senderTypeOf({ name: angle?.[1] || '', address }), ...(youWrote ? { youWrote: true } : {}), ...(isSignIn ? { isSignIn: true } : {}) };
}
