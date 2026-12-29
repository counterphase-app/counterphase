import { itemIdOf } from '../server/item-id.mjs';

export const story = 'Northbank opens the long awaited riverside path by the old ferry steps';
export const articleUrl = 'https://gazette.example/local/riverside-path';
export const feed = { url: 'https://gazette.example/rss', title: 'Northbank Gazette' };
export const syndicate = { url: 'https://dispatch.example/rss', title: 'Estuary Dispatch' };
export const source = 'mail:synthetic';
export const social = 'social:sample';
export const fullText = [
  'The old ferry steps reopened on Saturday after a timber ramp was fitted to the riverside path. On the first morning, volunteers showed visitors how to use the new gate by the water.',
  'The upper route passes the lock cottage and the community orchard. The council set aside six benches for the stretch where the path runs beside the reed beds.',
  'Work on the ramp began in April. The harbour team moved three mooring posts and marked the shallow channel with white buoys.',
  'A ranger will check the gate each morning for the next month. The path closes when the river reaches the upper line on the gauge at Northbank Bridge.',
].join('\n\n');

export function examples(now = Date.now()) {
  const rss = { guid: 'path', url: articleUrl + '?utm_source=rss', title: story, author: 'Avery Shaw', excerpt: 'The old ferry steps reopened on Saturday.',
    body: fullText, storyBody: true, publishedAt: now - 60_000 };
  const copy = { ...rss, url: 'https://dispatch.example/news/path-reopens', author: 'Estuary staff', body: rss.excerpt, storyBody: false };
  const related = { ...copy, guid: 'related', url: 'https://dispatch.example/news/river-budget', title: 'Council votes on maintenance budget for the riverside path' };
  const correction = { ...copy, guid: 'correction', url: articleUrl, title: 'Correction: The riverside path will open on Sunday' };
  const post = { externalId: 'post', kind: 'social', url: 'https://social.example/p/100', title: 'The path is open', author: 'Ferry Watch',
    sourceLabel: 'Ferry Watch', body: 'Worth a look ' + articleUrl + '?utm_medium=social', publishedAt: now - 30_000 };
  const newsletter = { externalId: 'single', kind: 'mail', title: story, author: 'River Letter <newsletter@letter.example>', sender: 'newsletter@letter.example',
    sourceLabel: 'Sample mail', body: rss.excerpt, storyMail: { links: [articleUrl], seen: false }, publishedAt: now - 15_000 };
  const digest = { ...newsletter, externalId: 'digest', title: 'River Letter weekly digest', storyMail: { links: [articleUrl, related.url], seen: false } };
  const personal = { ...newsletter, externalId: 'personal', title: 'Can we walk here on Sunday?', author: 'Taylor <taylor@example.test>',
    sender: 'taylor@example.test', body: 'Could we meet here?\n\n' + articleUrl, storyMail: undefined };
  return { rss, copy, related, correction, post, newsletter, digest, personal };
}

export async function seedStories(store, now, door) {
  const { rss, copy, related, correction, post, newsletter, digest, personal } = examples(now);
  await store.choose([['account', source, { ai: 'agent' }]]);
  const checked = { lastSuccessAt: now || Date.now() };
  await store.recordFetch(feed.url, [rss], checked);
  await store.recordFetch(syndicate.url, [copy, related, correction], checked);
  await store.upsertItems(social, [post]);
  await store.upsertItems(source, [newsletter, digest, personal]);
  const lead = [...(door ? door.listAll().values() : store.listAll(() => 'feeds'))].find(({ author }) => author === rss.author).id;
  return { lead, newsletter: itemIdOf(source, newsletter.externalId), digest: itemIdOf(source, digest.externalId), personal: itemIdOf(source, personal.externalId), post: itemIdOf(social, post.externalId) };
}
