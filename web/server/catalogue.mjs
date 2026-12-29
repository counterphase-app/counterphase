/** Match plain-language topics to the editable list of public feeds in feed-catalogue.json. */
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { CounterphaseError } from './errors.mjs';
import { assertFetchableUrl } from './safe-fetch.mjs';

export const CATALOGUE_PATH = fileURLToPath(new URL('./feed-catalogue.json', import.meta.url));
export const CATALOGUE_FORMAT = 'counterphase-feed-catalogue-1';

/**
 * @typedef {{ title: string, url: string, module?: string }} CatalogueFeed   `module` only when it is not `feeds` or `youtube`
 * @typedef {{ id: string, label: string, aliases: string[], feeds: CatalogueFeed[], short?: string }} CatalogueTopic   `short` is its name where there is little room
 * @typedef {{ format: string, starter: string[], topics: CatalogueTopic[] }} Catalogue   `starter` are the sets that the setup offers, in order
 */

/** @returns {Promise<Catalogue>} */
export async function loadCatalogue(filePath = CATALOGUE_PATH) {
  try {
    const catalogue = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (catalogue.format !== CATALOGUE_FORMAT) throw new Error('format');
    const ids = new Set();
    for (const topic of catalogue.topics) {
      if (!/^[a-z][a-z-]{1,30}$/.test(topic.id) || ids.has(topic.id) || !topic.label || !topic.feeds.length) {
        throw new Error('topic');
      }
      ids.add(topic.id);
      for (const feed of topic.feeds) {
        if (!feed.title) throw new Error('feed');
        assertFetchableUrl(feed.url);
      }
    }
    if (!catalogue.starter.length || !catalogue.starter.every((id) => ids.has(id))) throw new Error('starter');
    return catalogue;
  } catch (err) {
    throw new CounterphaseError(`The feed catalogue could not be read (${err.message}). Check feed-catalogue.json.`, 'bad_catalogue');
  }
}

const words = (text) =>
  String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * A topic matches when one of its names appears as whole words, so a sentence works as well as a list.
 *
 * @param {Catalogue} catalogue
 * @param {string[]} phrases
 * @returns {{ topics: CatalogueTopic[], unmatched: string[] }}
 */
export function matchTopics(catalogue, phrases) {
  const matched = new Set();
  const unmatched = [];
  for (const phrase of phrases) {
    const haystack = ` ${words(phrase).join(' ')} `;
    const hits = catalogue.topics.filter((topic) =>
      [topic.id, topic.label, ...topic.aliases].some((name) => haystack.includes(` ${words(name).join(' ')} `)),
    );
    if (!hits.length) unmatched.push(phrase);
    for (const topic of hits) matched.add(topic);
  }
  return { topics: catalogue.topics.filter((topic) => matched.has(topic)), unmatched };
}
