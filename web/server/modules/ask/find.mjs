/** The one place where Ask searches: as Find does, and only what the agents' door has. @param {any} run @param {string} words @returns {Promise<string[]>} Ids, best first */
export async function findItems(run, words) {
  const { ids } = await run.request('/api/search/asked', { query: words, zone: run.zone });
  return ids;
}

/** A complete lookup with an explicit Feed scope. Other requests keep the usual Ask path. */
export function feedTopic(text) {
  const request = text.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '');
  const match = /^(?:(?:show me|find(?: me)?|list|look for|search for)\s+(.+?)\s+(?:in|from)\s+(?:(?:the\s+)?my\s+|the\s+)?feed|search\s+(?:(?:the\s+)?my\s+|the\s+)?feed\s+for\s+(.+?))(?:\s+please)?[.!?]?$/i.exec(request);
  if (!match) return '';
  const topic = (match[1] || match[2]).replace(/^(?:(?:everything|all(?: posts| items| articles)?|(?:any\s+)?(?:posts|items|articles|results))\s+(?:about|on|matching|for)\s+)/i, '').trim();
  if (/^(?:it|this|that|them|these|those|everything|all|anything|something)$/i.test(topic)) return '';
  if (topic.length > 300 || !/[\p{L}\p{N}]/u.test(topic) || /[.!?;:\n]|\b(?:and (?:then|also|summari[sz]e|send|delete|archive|open|show|find|compare|tell|explain|write)|then|instead|except|excluding|since|before|after|last (?:week|month|year)|this (?:week|month|year))\b/i.test(topic)) return '';
  return topic;
}

/** Recognise an explicit description without treating incidental nouns as a target. */
export function describedItem(text) {
  const match = /\b(?:the|that) (email|mail|message|podcast|episode|video|article|post|note|event) (?:about|from|called|titled)\s+([^.!?\n]+)[.!?]?$/i.exec(text);
  if (!match) return null;
  const kinds = {
    email: ['mail'], mail: ['mail'], message: ['mail'], podcast: ['podcast'], episode: ['podcast'],
    video: ['video'], article: ['reading'], post: ['social'], note: ['note'], event: ['event'],
  };
  return { kinds: kinds[match[1].toLowerCase()], words: match[2].trim().slice(0, 200) };
}
