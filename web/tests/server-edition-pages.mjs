/** Two invented feeds with eighteen items each. */
import { ALPHA, BETA } from './server-tell-agent-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

const entry = (name, n) =>
  `<guid>${name}${n}</guid><title>${name} ${n}</title><link>https://site.example/${name}${n}</link><description>About ${name} ${n}</description><pubDate>${new Date(Date.now() - (n + 1) * 60_000).toUTCString()}</pubDate>`;
const many = (title, name) => rss(title, ...Array.from({ length: 18 }, (_, n) => entry(name, n)));

export const feedPages = () => ({ [ALPHA.url]: many('Alpha Daily', 'Alpha'), [BETA.url]: many('Beta Weekly', 'Beta') });
