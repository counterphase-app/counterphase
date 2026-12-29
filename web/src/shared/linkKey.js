/** When two web addresses are the same: one rule, for items in the store and for the feeds that the person follows. */

/** The same article often arrives with different tracking parameters. `http` or `https`, `www.` and a slash at the end make no difference. */
export function linkKey(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.pathname === '/' && !url.search) return '';
    for (const name of [...url.searchParams.keys()]) {
      if (/^(utm_|at_|fbclid$|gclid$|mc_cid$|mc_eid$|ref$|cmp$)/i.test(name)) url.searchParams.delete(name);
    }
    url.searchParams.sort();
    const fragment = /^#\d*$/.test(url.hash) ? '' : url.hash;
    return `${url.host.replace(/^www\./, '')}${url.pathname.replace(/\/$/, '')}${url.search}${fragment}`;
  } catch {
    return '';
  }
}

/** The same rule for a source. A feed can be the front page of a site, which is no article; an account has an id of its own. @param {string} value */
export function feedKey(value) {
  if (!/^https?:/i.test(value) || !URL.canParse(value)) return value;
  return linkKey(value) || new URL(value).host.replace(/^www\./, '');
}
