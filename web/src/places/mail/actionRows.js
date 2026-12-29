/**
 * A row of a newsletter's own buttons, which mean nothing as text: "Like 214 Comment 31 Restack Share", "READ IN APP".
 * Left out where Counterphase draws the text, as in Focus; the sender's layout keeps them as buttons.
 */
const ACTION_ROW = /^(?:\s*(?:(?:read|open|view|continue)(?: it| this(?: post| email)?)? in (?:the )?app|like[sd]?|comments?|share|restacks?|reply|subscribe|\d[\d.,]*\s*[km]?)\s*[·•|]?\s*)+$/i;
export const isActionRow = (text) => Boolean(String(text || '').trim()) && ACTION_ROW.test(String(text));
