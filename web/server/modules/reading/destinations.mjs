import { randomUUID } from 'node:crypto';
import { safeHttpUrl } from '../../text.mjs';
import { siteName } from '../../../src/shared/itemType.js';
import { dedupeArticlePictures } from './articles.mjs';
import { canFrame } from './page.mjs';
import { isReported, whyOfError } from '../mail/pictures.mjs';
import { ACCEPT_PICTURES } from './pictures.mjs';
import { pictureOfAnswer } from './picture-file.mjs';

export function createDestinations(ctx, openPage) {
  // Only image addresses are held in memory, briefly. A clicked link never becomes a Feed item or AI evidence.
  const pictures = new Map();
  const type = { jpg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', avif: 'avif' };
  return {
    async get(url, signal) {
      const address = safeHttpUrl(url);
      if (!address) return { state: 'failed', reason: 'invalid_url' };
      const page = await openPage(address, signal);
      const { article, final = address, state, reason } = page;
      const title = article?.pageTitle;
      // The site the trackers led to, never the tracker. `site` stays empty while it is unknown.
      const site = article?.site || (page.final && (final !== address || state !== 'failed') ? siteName(final) : '');
      // Never frame a subscriber-only (`paid`) or browser-only page: a credentialless iframe has no cookies and turns
      // cookie-bounce news sites (like Tamedia / 24heures.ch) into a blank broken-page frame.
      // Only an answer of the site itself says whether it allows a frame. Without one (a pause, say) nothing is framed.
      const website = page.final && !page.frameBlocked && ['ready', 'short', 'refused'].includes(state) && canFrame(final) ? final : '';
      const details = { state, reason, title, site, url: final, website, ...(page.frameBlocked ? { frameBlocked: true } : {}) };
      const hasBlocks = Boolean(article?.blocks?.length) && (state === 'ready' || state === 'paid' || (page.frameBlocked && state === 'short'));
      if (!hasBlocks) return details;
      if (!article.pictures.length) return { ...details, blocks: article.blocks };
      const { blocks } = dedupeArticlePictures({ blocks: article.blocks, pictures: article.pictures });
      const id = randomUUID();
      if (pictures.size >= 24) pictures.delete(pictures.keys().next().value);
      pictures.set(id, { until: ctx.now() + 30 * 60_000, addresses: article.pictures });
      return { ...details, id, blocks };
    },
    /** `reason` says why there is none. It is left out for a pixel or a drawing that nobody would miss. */
    async picture({ id, part }) {
      const none = (why) => ({ picture: null, ...(isReported(why) ? { reason: why } : {}) });
      const entry = pictures.get(id);
      const address = entry?.until > ctx.now() && Number.isInteger(part) ? entry.addresses[part] : null;
      if (!address) return none('unreachable');
      try {
        const result = await ctx.fetchFn(address, { headers: { Accept: ACCEPT_PICTURES }, maxBytes: 3 * 1024 * 1024 });
        const { file, why } = pictureOfAnswer(result);
        return file ? { picture: `data:image/${type[file.extension]};base64,${result.body.toString('base64')}` } : none(why);
      } catch (err) {
        return none(whyOfError(err));
      }
    },
  };
}
