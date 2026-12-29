import { isSafeExternalHref } from '../../shared/html.js';
import { urlCarriesSecret } from '../../shared/urlCredentials.js';
import { isFeedItem } from './edition.js';

export function copyFeedLinkEntry(item, store) {
  const url = item.sourceUrl;
  if (!isFeedItem(item) || item.private || item.localLabel?.localOnly || !isSafeExternalHref(url) || urlCarriesSecret(url)) return false;
  return {
    label: 'Copy original link',
    icon: 'link',
    async act() {
      try {
        await navigator.clipboard.writeText(url);
        store.showNotice('Link copied');
      } catch {
        store.showNotice('Couldn’t copy the link. Open the original to copy it from your browser.');
      }
    },
  };
}
