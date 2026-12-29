/**
 * The body of a long newsletter, for a summary: without the lines a mailing service puts around it. Only what is clearly
 * marked is left out, and when in doubt the text stays. Works on the plain text, after web addresses are taken out.
 */

/** A shorter result than this means the marks were read wrongly: the whole text is kept. */
const MIN_KEPT = 400;
const HEAD_CHARS = 2000;
/** A footer is looked for only this close to the end. */
const TAIL_CHARS = 1500;
const SPONSOR_LINES = 10;
const SPONSOR_CHARS = 900;

const BROWSER_RE = /^(?:(?:view|read|open)\b.{0,40}\b(?:in (?:your |a )?(?:web )?browser|online|on the web|in the app)|(?:having trouble|can['’]t (?:see|view|read)).{0,60}\b(?:browser|online))\W*$/i;
const FORWARDED_RE = /^(?:forwarded (?:this|to you).{0,80}subscribe.{0,30}|was this (?:email )?forwarded to you\?.{0,60})$/i;
const NETWORK = '(?:x|twitter|linkedin|instagram|facebook|youtube|threads|bluesky|mastodon|tiktok|whatsapp|reddit|website|share|like|comment|restack|subscribe|follow(?: us)?(?: on)?)';
/** Two or more of them on one line, and nothing else. */
const SOCIAL_ROW_RE = new RegExp(`^\\W*${NETWORK}(?:[\\s|·•/,–—-]+${NETWORK})+\\W*$`, 'i');
const PADDING_RE = /^[\s\u034f\u00ad\u200b-\u200f\u2007\u2060\ufeff]+$/u;

/** The opening line of an advert that says it is one. */
const SPONSOR_RE = /^\W*(?:sponsored(?: (?:by|content|message|post))?|a (?:message|word) from (?:our |today['’]s )?(?:sponsor|partner)s?|(?:today|this week)['’]s sponsor|(?:presented|brought to you) by|together with|in partnership with|advertisement|partner content)/i;
/** After those words: nothing, a colon or a dash, or a name. A sentence that only begins with them is kept. */
const SPONSOR_NAME_RE = /^(?:\W*$|\s*[:|–—]|\s+\p{Lu}|\s+\d)/u;
const isSponsorLine = (line) => {
  const found = SPONSOR_RE.exec(line);
  return Boolean(found) && line.length <= 100 && SPONSOR_NAME_RE.test(line.slice(found[0].length));
};
/** Where such an advert ends: its own button, or a line that says so. */
const SPONSOR_END_RE = /^(?:(?:try|get|start|claim|book|shop|learn more|find out more|sign up|download|join|visit|see how|read more)\b[^.!?]{0,70}|.{0,70}(?:→|➔|»)|end of (?:sponsor(?:ed)?(?: message| section)?|advert(?:isement)?))\s*$/i;
const RULE_RE = /^\s*(?:[-–—_*=~]{3,}|(?:[*•·◆⸻]\s*){1,5})\s*$/u;

const FOOTER_RE = /^\W{0,3}(?:unsubscribe\b|to unsubscribe\b|you(?:['’]re| are)? (?:receiving|received|getting) (?:this|these|it)\b|you received (?:this|it)\b|(?:manage|update) (?:your )?(?:email )?(?:preferences|subscription)\b|©|\(c\) ?\d{4}|copyright (?:©|\d{4}))/i;

const isHousekeeping = (line) => BROWSER_RE.test(line) || FORWARDED_RE.test(line) || SOCIAL_ROW_RE.test(line);

/** The index after the advert that starts at `from`, or `from` when its end is not clear. */
function sponsorEnd(lines, from) {
  let chars = 0;
  for (let at = from + 1, seen = 0; at < lines.length && seen < SPONSOR_LINES; at += 1) {
    const line = lines[at].trim();
    if (!line) continue;
    chars += line.length;
    if (chars > SPONSOR_CHARS) break;
    seen += 1;
    if (line.length <= 90 && SPONSOR_END_RE.test(line)) {
      let end = at + 1;
      while (end < lines.length && (!lines[end].trim() || RULE_RE.test(lines[end]))) end += 1;
      return end;
    }
  }
  return from;
}

/** @param {string} text  @returns {string} */
export function issueBody(text) {
  const lines = String(text || '').split('\n');
  const kept = [];
  let position = 0;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at].trim();
    const inHead = position < HEAD_CHARS;
    position += lines[at].length + 1;
    if (inHead && line) {
      if (PADDING_RE.test(lines[at]) || isHousekeeping(line)) {
        // What stands above the browser link is the preheader that a mail list shows.
        if (BROWSER_RE.test(line) && kept.filter((one) => one.trim()).length <= 2 && kept.join('').length <= 200) kept.length = 0;
        continue;
      }
      if (isSponsorLine(line)) {
        const end = sponsorEnd(lines, at);
        if (end > at) { at = end - 1; continue; }
      }
    }
    kept.push(lines[at]);
  }
  // The footer: from the first line that clearly starts it, near the end.
  let tail = 0;
  let cut = kept.length;
  for (let at = kept.length - 1; at >= 0 && tail <= TAIL_CHARS; at -= 1) {
    const line = kept[at].trim();
    tail += line.length + 1;
    if (tail <= TAIL_CHARS && line.length <= 300 && FOOTER_RE.test(line)) cut = at;
  }
  if (cut < kept.length) {
    while (cut > 0 && (!kept[cut - 1].trim() || RULE_RE.test(kept[cut - 1]) || isHousekeeping(kept[cut - 1].trim()))) cut -= 1;
  }
  const body = kept.slice(0, cut).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return body.length >= MIN_KEPT ? body : String(text || '');
}
