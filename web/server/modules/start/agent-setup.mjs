import { CLIS } from '../../ai-detect.mjs';
import { moduleOfFeed } from '../../item-modules.mjs';
import { PARTS } from '../../setup-parts.mjs';

const sourceParts = Object.entries(PARTS).filter(([name]) => name !== 'tasks');
export const isSetupHost = (host) => host === 'claude' || host === 'codex';

/** What the setup can ask about. Only an approved agent hears how much of each there is. @param {any} ctx @param {{ hasCounts: boolean }} options */
export async function discoverSetupSources(ctx, { hasCounts }) {
  if (!hasCounts) return sourceParts.map(([name]) => ({ name }));
  const counts = { mail: ctx.accounts.list('mail').length, calendar: ctx.accounts.list('calendar').length };
  const seen = new Set();
  for (const feed of await ctx.getAllFeeds()) {
    if (seen.has(feed.url)) continue;
    seen.add(feed.url);
    const name = sourceParts.find(([, module]) => module === moduleOfFeed(feed))?.[0];
    if (name) counts[name] = (counts[name] || 0) + 1;
  }
  return sourceParts.map(([name]) => ({ name, count: counts[name] || 0 }));
}

/** Aggregate the active, shared items already available to the Brief. */
export function firstThreadBrief(door, frontPage) {
  const counts = {};
  const entries = door.listAll();
  const picks = new Set([...(frontPage?.top || []), ...(frontPage?.more || [])]);
  let selected = 0;
  for (const item of entries.values()) {
    if (!item.isHere || item.status !== 'active') continue;
    if (!sourceParts.some(([, module]) => module === item.module)) continue;
    if (picks.has(item.id)) selected += 1;
    counts[item.module] = (counts[item.module] || 0) + 1;
  }
  const mail = counts.mail || 0;
  const events = counts.calendar || 0;
  const reading = (counts.feeds || 0) + (counts.youtube || 0) + (counts.podcasts || 0) + (counts.social || 0);
  if (!mail && !events && !reading) return null;
  return {
    lines: [
      mail && `${mail} shared mail ${mail === 1 ? 'message is' : 'messages are'} available.`,
      events && `${events} shared calendar ${events === 1 ? 'entry is' : 'entries are'} available.`,
      selected && `Your Brief has ${selected} shared ${selected === 1 ? 'pick' : 'picks'}.`,
      reading && `${reading} shared feed ${reading === 1 ? 'item is' : 'items are'} available.`,
    ].filter(Boolean),
    nextPrompts: ['Open Counterphase', 'Is Counterphase working?', ...(mail ? ['What needs a reply?'] : reading ? ['Show my latest feed items'] : [])],
  };
}

export const setupHostLabel = (host) => isSetupHost(host) ? CLIS[host].label : null;
