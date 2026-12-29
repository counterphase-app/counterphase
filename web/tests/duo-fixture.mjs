import assert from 'node:assert/strict';

import { createAiModule } from '../server/modules/ai/index.mjs';
import reading from '../server/modules/reading/index.mjs';
import sources from '../server/modules/sources/index.mjs';
import { TRANSCRIPT_CONSENT } from '../src/player/transcript-request.js';
import { until } from './server-mail-helpers.mjs';
import { openReaders } from './server-readers-helpers.mjs';
import { rss } from './server-sources-helpers.mjs';

export const duo = {
  review: {
    title: 'Juniper Duo review: one hinge, two hands',
    author: 'Mina Bell', platform: 'RSS', url: 'https://bench.example/duo-review',
    quote: 'Opening the review unit one-handed took three attempts during the Juniper Duo launch at Alder Foundry.',
  },
  post: {
    author: 'Ada Vale', platform: 'Mastodon', url: 'https://field.example/@ada/1',
    quote: 'Taking notes on the outer screen worked with gloves on.',
  },
  podcast: {
    title: 'The quiet room behind the Duo demo',
    author: 'Workbench Radio', platform: 'Podcast', url: 'https://radio.example/duo-episode',
    speaker: 'Jo Finch', timeSec: 35.25,
    quote: 'From the back row I could hear the fan during the Juniper Duo launch at Alder Foundry, even after the room emptied.',
  },
};
export const buyingGuide = 'Juniper Duo accessories: a buying guide';
const privateTitle = 'Private Duo launch notes';
export const guideUrl = 'https://bench.example/guide';
export const privateUrl = 'https://bench.example/private-notes';
export const paraphrasedDuo = {
  ...duo,
  post: { ...duo.post, quote: 'At Alder Foundry this morning, I could take notes with gloves on when Juniper unveiled the Duo.' },
  podcast: { ...duo.podcast, quote: 'The Duo fan was audible even from the back row of the Foundry after Juniper’s demo at Alder.' },
};
export const decoys = [
  { title: 'Different launch at Alder Foundry', url: 'https://dispatch.example/spindle', hours: 3.5,
    body: 'At Alder Foundry, Juniper unveiled the Spindle, a new desk lamp with an adjustable shade.' },
  { title: 'Later event at Alder Foundry', url: 'https://dispatch.example/auction', hours: 1.5,
    body: 'At Alder Foundry, Juniper donated a Duo to the library auction after bidding closed.' },
];
export const captions = 'https://radio.example/episode.vtt';
export const audio = 'https://radio.example/episode.mp3';

export function duoSources(coverage) {
  const paraphrased = coverage === paraphrasedDuo;
  const post = paraphrased ? coverage.post.quote
    : `${coverage.post.quote} I tried it myself at the Juniper Duo launch at Alder Foundry this morning.`;
  const dispatchFeed = 'https://dispatch.example/feed';
  const reviewFeed = 'https://bench.example/feed';
  const podcastFeed = 'https://radio.example/feed';
  const stamp = (hours) => new Date(Date.now() - hours * 3600_000);
  const entry = (title, url, hours, fields) => `<guid>${url}</guid><title>${title}</title><link>${url}</link>
    <pubDate>${stamp(hours).toUTCString()}</pubDate>${fields}`;
  const article = (body) => `<content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[<p>${body}</p>]]></content:encoded>`;
  return {
    post,
    feeds: [{ url: reviewFeed, title: 'The Bench' }, { url: podcastFeed, title: 'Workbench Radio' },
      ...(paraphrased ? [{ url: dispatchFeed, title: 'Dispatch' }] : [])],
    pages: {
      [reviewFeed]: rss('The Bench',
        entry(coverage.review.title, coverage.review.url, 1, article(coverage.review.quote)
          + `<dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">${coverage.review.author}</dc:creator>`),
        entry(buyingGuide, guideUrl, 2,
          article('Choose a case with open corners if you charge the Juniper Duo on a stand.')),
        entry(privateTitle, privateUrl, 5,
          article('Personal notes from the Juniper Duo launch at Alder Foundry include a private reminder.'))),
      [dispatchFeed]: rss('Dispatch', ...decoys.map(({ title, url, hours, body }) => entry(title, url, hours, article(body)))),
      [podcastFeed]: rss('Workbench Radio',
        entry(coverage.podcast.title, coverage.podcast.url, 4, `<description>A field recording from the demo room.</description>
          <enclosure url="${audio}" type="audio/mpeg"/><itunes:duration>60</itunes:duration>
          <podcast:transcript xmlns:podcast="https://podcastindex.org/namespace/1.0" url="${captions}" type="text/vtt"/>`)),
      [captions]: `WEBVTT

00:35.250 --> 00:39.000
<v ${coverage.podcast.speaker}>${coverage.podcast.quote}</v>`,
      'https://field.example/api/v1/accounts/lookup': { id: '7', username: 'ada', display_name: coverage.post.author },
      'https://field.example/api/v1/accounts/7/statuses': [{
        id: '1', created_at: stamp(3).toISOString(), url: coverage.post.url, content: `<p>${post}</p>`,
        account: { username: 'ada', acct: 'ada', display_name: coverage.post.author }, media_attachments: [],
      }],
    },
  };
}

export async function prepareDuo(fixture, coverage, post) {
  const paraphrased = coverage === paraphrasedDuo;
  const { person, internet } = fixture;
  assert.equal((await person('/api/sources/add', { address: '@ada@field.example' })).body.added, coverage.post.author);
  await fixture.refresh();
  const items = async () => (await person('/api/items')).body.items;
  await until(async () => (await items()).some(({ sourceUrl }) => sourceUrl === coverage.post.url), 'followed post');
  const entries = await items();
  const episode = entries.find(({ title }) => title === coverage.podcast.title);
  assert.ok(episode?.transcriptRevision);
  const asked = (url) => internet.requests.filter((request) => request.url === url).length;
  assert.equal(asked(captions), 0);
  assert.equal((await person('/api/sources/transcript', {
    id: episode.id, revision: episode.transcriptRevision, consent: TRANSCRIPT_CONSENT,
  })).body.state, 'shown');
  assert.equal((await person('/api/choices/private', {
    id: entries.find(({ title }) => title === privateTitle).id, private: true,
  })).status, 200);
  if (paraphrased) {
    const current = await items();
    const launch = Object.values(coverage).map(({ url }) => current.find(({ sourceUrl }) => sourceUrl === url));
    const privateId = entries.find(({ sourceUrl }) => sourceUrl === privateUrl).id;
    for (const [index, { storyEvidence, storyEvents, id }] of launch.entries()) {
      assert.ok(storyEvidence);
      assert.ok(!storyEvents.local.includes(privateId));
      for (const other of launch.slice(index + 1)) {
        assert.ok(storyEvidence.phrases.filter((phrase) => other.storyEvidence.phrases.includes(phrase)).length < 2);
        assert.ok(other.storyEvents.local.includes(id));
      }
    }
  }
  return { ...fixture, asked, post };
}

export async function duoFixture(t, coverage) {
  const { post, ...sourcesFixture } = duoSources(coverage);
  const fixture = await openReaders(t, {
    accounts: [], modules: [sources, reading, createAiModule()], ...sourcesFixture,
  });
  return prepareDuo(fixture, coverage, post);
}
