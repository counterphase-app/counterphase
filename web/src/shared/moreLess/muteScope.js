/** Use the publisher's domain for a domain mute. */
export function hostOfLink(link) {
  try {
    const url = new URL(link);
    return ['http:', 'https:'].includes(url.protocol) ? url.hostname.replace(/^www\./i, '') : '';
  } catch {
    return '';
  }
}
