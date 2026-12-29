/**
 * Loose identity matching for article, newsletter and lead images.
 * Publishers commonly serve the same photograph as an og:image / feed lead and again inside the article body
 * at different widths, crops, quality levels, CDN paths or query parameters.
 */

const STRIP_QUERY_PARAMS = new Set([
  'w', 'h', 'width', 'height', 'crop', 'fit', 'quality', 'q', 'strip', 'resize', 'dpr',
  'auto', 'fm', 'format', 'fl', 's', 'size', 'zoom', 'gravity', 'g', 'ar', 'aspect',
  'c', 'f', 't', 'bg', 'blur', 'sharp', 'sig', 'imwidth', 'impolicy', 'output-quality',
  'downsize', 'tr', 'smart', 'rect', 'fp-x', 'fp-y', 'ixlib', 'ver', 'v', 'cb', 'lossy',
  'ssl', 'p', 'mode', 'upscale', 'sharpen', 'progressive', 'interlace', 'optimize',
]);

const GENERIC_STEMS = new Set([
  'image', 'images', 'photo', 'photos', 'picture', 'pic', 'img', 'cover', 'banner',
  'header', 'hero', 'lead', 'default', 'thumb', 'thumbnail', 'avatar', 'logo', 'icon',
  'featured', 'article', 'story', 'post', 'main', 'index', 'file', 'media', 'asset',
]);

const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|avif|gif|jfif|bmp|tiff?)$/i;
const SUFFIX_RE = /(?:[-_.](?:\d{2,4}x\d{2,4}(?:[-_.]?\d*[a-z]*)?|(?:w|h|width|height|size|q|quality|dpr)[-_.]?\d+|\d{2,4}[wh]|@?[23]x|scaled|crop|cropped|resized|thumb|thumbnail|small|medium|med|large|lg|xl|xxl|hero|wide|tall|full|original|orig|lead|cover|card|social|og|header|banner|square|landscape|portrait|desktop|mobile|retina|hd|sd|low|high|max|min|webp|avif))+$/i;

const TRANSFORM_SEGMENT_RE = /^(?:resize|crop|fit-in|smart|thumb|thumbnail|scale|transform|cdn-cgi|image|fetch|filters:[^/]+|\d{2,4}x\d{2,4}|[wh]_\d+|(?:[a-z]{1,3}_[^/,]+)(?:,[a-z]{1,3}_[^/,]+)*|(?:(?:w|h|width|height|quality|format|fit|crop|dpr|gravity|sharpen|auto)=[^/,]+)(?:,(?:w|h|width|height|quality|format|fit|crop|dpr|gravity|sharpen|auto)=[^/,]+)*|v\d{6,})$/i;

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Unwrap common image proxy / CDN wrapper URLs (Next.js, Cloudflare, Substack, WordPress Photon, etc.). */
function unwrapImageProxy(raw) {
  let current = String(raw || '').trim();
  for (let hop = 0; hop < 3; hop += 1) {
    let url;
    try {
      url = new URL(current);
    } catch {
      return null;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;

    // Next.js /_next/image?url=... or generic image proxy with ?url=https://...
    const embeddedParam = url.searchParams.get('url') || url.searchParams.get('src') || url.searchParams.get('image');
    if (embeddedParam && (/^\/_next\/image$/i.test(url.pathname) || /\/(?:image|img|proxy|resize|thumb)/i.test(url.pathname))) {
      try {
        const next = new URL(embeddedParam, url.origin).href;
        if (next !== current) {
          current = next;
          continue;
        }
      } catch { /* ignore */ }
    }

    // Cloudflare /cdn-cgi/image/<options>/<rest>
    const cfMatch = /^\/cdn-cgi\/image\/[^/]+\/(.+)$/i.exec(url.pathname);
    if (cfMatch) {
      const rest = safeDecode(cfMatch[1]);
      try {
        current = /^https?:\/\//i.test(rest) ? rest : new URL(`/${rest.replace(/^\/+/, '')}`, url.origin).href;
        continue;
      } catch { /* ignore */ }
    }

    // Substack CDN /image/fetch/<options>/<encoded-https-url>
    const substackMatch = /\/image\/fetch\/[^/]+\/(https?(?::|%3A).+)$/i.exec(url.pathname);
    if (substackMatch) {
      const decoded = safeDecode(substackMatch[1]);
      if (/^https?:\/\//i.test(decoded) && decoded !== current) {
        current = decoded;
        continue;
      }
    }

    // WordPress Photon i0.wp.com/<host>/<path>
    if (/^i[0-3]\.wp\.com$/i.test(url.hostname)) {
      const rest = url.pathname.replace(/^\/+/, '');
      if (rest.includes('/')) {
        current = `https://${rest}${url.search}`;
        continue;
      }
    }

    return url;
  }
  try {
    return new URL(current);
  } catch {
    return null;
  }
}

function registrableDomain(hostname) {
  const parts = String(hostname || '').toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join('.') : parts.join('.');
}

export function normalizeImageIdentity(rawUrl) {
  const url = unwrapImageProxy(rawUrl);
  if (!url) return null;

  const keptParams = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (!STRIP_QUERY_PARAMS.has(key.toLowerCase())) keptParams.push([key.toLowerCase(), value]);
  }
  keptParams.sort(([a], [b]) => a.localeCompare(b));
  const identityQuery = keptParams.map(([k, v]) => `${k}=${v}`).join('&');

  const rawSegments = url.pathname.split('/').filter(Boolean).map(safeDecode);
  if (!rawSegments.length) return null;

  const fileSegment = rawSegments.at(-1);
  const dirSegments = rawSegments.slice(0, -1).filter((seg) => !TRANSFORM_SEGMENT_RE.test(seg));

  const withoutExt = fileSegment.replace(IMAGE_EXT_RE, '');
  const normalizedStem = withoutExt.replace(SUFFIX_RE, '').toLowerCase().trim();
  const stem = normalizedStem || withoutExt.toLowerCase().trim();
  const canonicalPath = [...dirSegments.map((s) => s.toLowerCase()), stem].join('/');

  return {
    host: url.hostname.toLowerCase().replace(/^www\./, ''),
    domain: registrableDomain(url.hostname),
    canonicalPath,
    stem,
    identityQuery,
  };
}

/**
 * True when two image URLs refer to the same underlying photograph (even at different sizes, crops,
 * CDN resize paths or query-string variants).
 */
export function sameImageUrl(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const ia = normalizeImageIdentity(a);
  const ib = normalizeImageIdentity(b);
  if (!ia || !ib) return false;
  if (ia.identityQuery !== ib.identityQuery) return false;

  if (ia.canonicalPath && ia.canonicalPath === ib.canonicalPath) {
    if (ia.host === ib.host || ia.domain === ib.domain) return true;
    // Different CDN hosts serving the same path with at least a folder + non-trivial name
    if (ia.canonicalPath.includes('/') && ia.stem.length >= 4) return true;
  }

  if (ia.stem && ia.stem === ib.stem && ia.stem.length >= 6 && !GENERIC_STEMS.has(ia.stem)) {
    return true;
  }

  return false;
}
