// Invented newsletters and web pages for links opened in the reading pane. Modelled on the shape of a Substack post, a
// Brevo (Sendinblue) campaign and a table-layout news digest, with invented names, addresses and text only.
import { safeFetch } from '../server/safe-fetch.mjs';
import { png } from './server-reading-helpers.mjs';

const list = (id) => ({ 'List-Id': `<${id}>`, 'List-Unsubscribe': `<https://${id}/off>` });
const words = (n, seed) => Array.from({ length: n }, (_, i) => `${seed} ${['harbour', 'tide', 'quay', 'ferry', 'lantern', 'net'][i % 6]} sentence number ${i + 1} keeps the reader company.`).join(' ');

export const SUBSTACK_TITLE = 'What the lighthouse keeper wrote down';
export const BREVO_TITLE = 'Winter workshops at Atelier Lumen';
export const DIGEST_TITLE = 'Morning Quay Digest: the footbridge, the ferry and the fish market';

export const LINKS = {
  substackArticle: 'https://harbournotes.substack.example/redirect/2/eyJlIjoiaHR0cHM6Ly9oYXJib3Vybm90ZXMifQ',
  substackApp: 'https://open.substack.example/pub/harbournotes/p/lighthouse?utm_source=email',
  tracked: 'https://click.mc.quaypost.example/?qs=footbridge1',
  paywall: 'https://click.mc.quaypost.example/?qs=market2',
  scriptOnly: 'https://click.mc.quaypost.example/?qs=ferry3',
  blocked: 'https://click.mc.quaypost.example/?qs=video4',
  brevo: 'https://r.sp1-brevo.example/mk/cl/f/sh/WinterWorkshops1',
};

export const FINAL = {
  substack: 'https://harbournotes.substack.example/p/lighthouse',
  footbridge: 'https://www.quaypost.example/news/footbridge-reopens',
  market: 'https://www.quaypost.example/news/fish-market',
  ferry: 'https://ferries.quaypost.example/live/winter-timetable',
  video: 'https://tv.quaypost.example/watch/storm',
  brevo: 'https://atelier-lumen.example/journal/winter-workshops',
};

const substack = `<div style="display:none;max-height:0;overflow:hidden">The keeper's notebook, the lamp and the long winter.</div>
<table role="presentation" width="100%" style="background:#ffffff"><tr><td align="center">
<table role="presentation" width="550" style="width:550px;max-width:550px;font-family:-apple-system,Segoe UI,sans-serif;color:#363737">
<tr><td align="right" style="padding:12px 0"><a href="${LINKS.substackApp}" style="display:inline-block;padding:8px 14px;border:1px solid #dddddd;border-radius:4px;color:#363737;font-size:12px;text-decoration:none;letter-spacing:.08em">READ IN APP</a></td></tr>
<tr><td style="padding:12px 0"><h1 style="font-size:32px;line-height:38px;margin:0"><a href="${LINKS.substackArticle}" style="color:#363737;text-decoration:none">${SUBSTACK_TITLE}</a></h1>
<h3 style="font-weight:400;color:#777777;margin:8px 0 0">Forty winters of weather, in pencil</h3></td></tr>
<tr><td style="padding:12px 0;font-size:13px;color:#777777"><img src="https://pics.example/avatar-mara.png" width="32" height="32" alt="" style="border-radius:16px;vertical-align:middle"> Mara Quill · Dec 20</td></tr>
<tr><td style="padding:8px 0;border-top:1px solid #eeeeee;border-bottom:1px solid #eeeeee">
<a href="https://harbournotes.substack.example/action/like"><img src="https://pics.example/icon-heart.png" width="18" height="18" alt="Like"></a> <span>214</span>
<a href="https://harbournotes.substack.example/action/comment"><img src="https://pics.example/icon-comment.png" width="18" height="18" alt="Comment"></a> <span>31</span>
<a href="https://harbournotes.substack.example/action/restack"><img src="https://pics.example/icon-restack.png" width="18" height="18" alt="Restack"></a>
<a href="https://harbournotes.substack.example/action/share"><img src="https://pics.example/icon-share.png" width="18" height="18" alt="Share"></a></td></tr>
<tr><td style="padding:20px 0;font-family:Georgia,serif;font-size:17px;line-height:27px">
<p>The keeper wrote down the weather every morning at six. Wind, sea, cloud and one line about the lamp.</p>
<p>His notebooks are now in the <a href="${LINKS.substackArticle}">harbour archive</a>, and the archivist let me read the winter of the great storm.</p>
<p><img src="https://pics.example/notebook.png" width="550" height="330" alt="An open notebook with pencil entries"></p>
<p>Read the <a href="https://harbournotes.substack.example/redirect/2/archive">full archive notes</a> or reply to this letter.</p>
<p style="text-align:center"><a href="https://harbournotes.substack.example/subscribe" style="display:inline-block;background:#ff6719;color:#ffffff;padding:12px 22px;border-radius:4px;text-decoration:none;font-family:sans-serif">Subscribe now</a></p>
</td></tr>
<tr><td style="padding:20px 0;font-size:12px;color:#999999;text-align:center">© 2026 Mara Quill · <a href="https://harbournotes.substack.example/off" style="color:#999999">Unsubscribe</a></td></tr>
</table></td></tr></table>`;

const brevo = `<table role="presentation" width="100%" bgcolor="#eef0f3" style="background:#eef0f3"><tr><td align="center" style="padding:24px 0">
<table role="presentation" width="600" style="width:600px;background:#ffffff;font-family:Helvetica,Arial,sans-serif">
<tr><td bgcolor="#1d2b3a" style="background:#1d2b3a;padding:22px 30px;color:#ffffff"><img src="https://pics.example/lumen-logo.png" width="120" height="32" alt="Atelier Lumen"><p style="margin:10px 0 0;color:#c9d6e3;font-size:13px">Letters from the workshop</p></td></tr>
<tr><td><img src="https://pics.example/lumen-hero.png" width="600" height="280" alt="A bench with glass lanterns" style="display:block;width:100%"></td></tr>
<tr><td style="padding:26px 30px;color:#2a2f36;font-size:16px;line-height:25px">
<h2 style="margin:0 0 12px;font-size:24px;color:#1d2b3a">${BREVO_TITLE}</h2>
<p>From January we open the bench on Thursday evenings. Bring an old lamp and leave with a working one.</p>
<p>Places are small: eight people at a time, tools and tea included.</p>
<table role="presentation" align="center"><tr><td bgcolor="#d9480f" style="background:#d9480f;border-radius:6px;padding:12px 24px"><a href="${LINKS.brevo}" style="color:#ffffff;text-decoration:none;font-weight:bold">See the dates</a></td></tr></table>
</td></tr>
<tr><td bgcolor="#f6f7f9" style="padding:18px 30px;font-size:12px;color:#6b7480">Atelier Lumen, 3 Glass Lane · <a href="https://r.sp1-brevo.example/mk/un/off" style="color:#6b7480">Unsubscribe</a></td></tr>
</table></td></tr></table>`;

const row = (title, text, href, picture) => `<tr><td style="padding:14px 0;border-bottom:1px solid #e3e3e3"><table role="presentation" width="100%"><tr>
<td width="96" valign="top"><img src="https://pics.example/${picture}.png" width="88" height="66" alt=""></td>
<td valign="top" style="font-family:Arial,sans-serif"><a href="${href}" style="color:#0b3d91;font-size:17px;font-weight:bold;text-decoration:none">${title}</a><p style="margin:4px 0 0;color:#333333;font-size:14px;line-height:20px">${text}</p></td></tr></table></td></tr>`;

const digest = `<table role="presentation" width="100%" bgcolor="#f4f1ea"><tr><td align="center">
<table role="presentation" width="640" style="width:640px;background:#ffffff;padding:0 24px">
<tr><td style="padding:16px 0;font-family:Arial,sans-serif;font-size:11px;color:#777777">Having trouble viewing this email? <a href="https://click.mc.quaypost.example/?qs=web0">View it in your browser</a></td></tr>
<tr><td style="padding:8px 0 16px;border-bottom:3px solid #0b3d91;font-family:Georgia,serif;font-size:30px;color:#0b3d91">The Quay Post</td></tr>
<tr><td style="padding:12px 0 4px;font-family:Arial,sans-serif;font-size:12px;letter-spacing:.1em;color:#a33">TOP STORIES</td></tr>
${row('The footbridge reopens on Saturday', 'Engineers replaced the deck and added a higher railing.', LINKS.tracked, 'bridge')}
${row('Fish market prices climb before the holidays', 'Subscribers can read how the auction changed this year.', LINKS.paywall, 'market')}
${row('Live: the winter ferry timetable', 'The new times, updated as boats leave.', LINKS.scriptOnly, 'ferry')}
${row('Watch: the storm from the harbour wall', 'Two minutes of film from Tuesday night.', LINKS.blocked, 'storm')}
<tr><td style="padding:18px 0;font-family:Arial,sans-serif;font-size:11px;color:#777777">The Quay Post, Harbour Street · <a href="https://click.mc.quaypost.example/?qs=off">Unsubscribe</a></td></tr>
</table></td></tr></table>`;

export const NEWSLETTER_MAILS = [
  { from: 'Harbour Notes <harbournotes@substack.example>', subject: SUBSTACK_TITLE, ago: 1, headers: list('harbournotes.substack.example'), html: substack },
  { from: 'Atelier Lumen <news@atelier-lumen.example>', subject: BREVO_TITLE, ago: 2, headers: list('atelier-lumen.example'), html: brevo },
  { from: 'The Quay Post <digest@quaypost.example>', subject: DIGEST_TITLE, ago: 3, headers: list('quaypost.example'), html: digest },
  { from: 'Ines Marsh <ines@marsh.example>', subject: 'The footbridge article', ago: 4, text: `Hello,\n\nHave you seen this? ${LINKS.tracked}\n\nInes` },
];

const html = (body, headers = {}) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body });
const redirect = (location, status = 302) => ({ status, headers: { location }, body: '' });
const article = (title, site, text) => html(`<!doctype html><html><head><title>${title} | ${site}</title><meta property="og:site_name" content="${site}"><meta property="og:title" content="${title}"></head>
<body><header><nav><a href="/">Home</a></nav></header><article><h1>${title}</h1><p>${text}</p><p>${words(40, 'The')}</p>
<p>More from the <a href="https://www.quaypost.example/news/harbour">harbour desk</a>.</p><p>${words(30, 'Another')}</p></article></body></html>`);

/** The internet as the server sees it. Every address must be in here: anything else is unreachable. */
export const PAGES = {
  // Substack: one redirect to the post.
  [LINKS.substackArticle]: redirect(FINAL.substack),
  [FINAL.substack]: article(SUBSTACK_TITLE, 'Harbour Notes', 'The keeper wrote down the weather every morning at six.'),
  // Six hops, two of them pages that send the reader on: an email provider, an ad server, a shortener and the publisher's own.
  [LINKS.tracked]: redirect('https://t.quaypost.example/r/footbridge1'),
  'https://t.quaypost.example/r/footbridge1': html('<html><head><noscript><meta http-equiv="refresh" content="0;URL=\'https://ad.serve.example/click?id=7&amp;to=fb\'"></noscript><script>location.replace("https://ad.serve.example/click?id=7&to=fb")</script></head><body></body></html>'),
  'https://ad.serve.example/click?id=7&to=fb': redirect('http://go.short.example/fb1', 301),
  'http://go.short.example/fb1': html('<html><body><p>Redirecting you now… <a href="https://quaypost.example/news/footbridge-reopens">click here</a> if nothing happens.</p></body></html>'),
  'https://quaypost.example/news/footbridge-reopens': redirect('https://www.quaypost.example/news/footbridge-reopens?from=email', 301),
  'https://www.quaypost.example/news/footbridge-reopens?from=email': redirect(FINAL.footbridge),
  [FINAL.footbridge]: article('The footbridge reopens on Saturday', 'The Quay Post', 'Engineers replaced the deck boards and added a higher railing.'),
  // Behind a subscription: a few words, then the wall.
  [LINKS.paywall]: redirect(FINAL.market),
  [FINAL.market]: html(`<!doctype html><html><head><title>Fish market prices climb | The Quay Post</title><meta property="og:site_name" content="The Quay Post"><script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script></head><body><article><h1>Fish market prices climb before the holidays</h1><p>The auction opened early on Monday.</p><div class="paywall">Subscribe to keep reading.</div></article></body></html>`),
  // A page made by script only.
  [LINKS.scriptOnly]: redirect(FINAL.ferry),
  [FINAL.ferry]: html('<!doctype html><html><head><title>Winter timetable | Quay Ferries</title><meta property="og:site_name" content="Quay Ferries"></head><body><div id="root"></div><script src="/app.js"></script></body></html>'),
  // A page that forbids framing.
  [LINKS.blocked]: redirect(FINAL.video),
  [FINAL.video]: html('<!doctype html><html><head><title>The storm from the harbour wall | Quay TV</title><meta property="og:site_name" content="Quay TV"></head><body><video src="storm.mp4"></video><p>Two minutes of film.</p></body></html>', { 'x-frame-options': 'SAMEORIGIN' }),
  // Brevo: its click tracker, then the workshop's journal.
  [LINKS.brevo]: redirect(FINAL.brevo),
  [FINAL.brevo]: article(BREVO_TITLE, 'Atelier Lumen', 'From January we open the bench on Thursday evenings.'),
};

/** What the website frame loads in the browser itself, for screenshots. Only addresses the frame is meant to show. */
export const FRAMED = {
  [FINAL.market]: '<!doctype html><body style="font-family:Georgia,serif;margin:0"><div style="background:#0b3d91;color:#fff;padding:14px 22px;font:bold 22px Georgia">The Quay Post</div><main style="max-width:640px;margin:24px auto;padding:0 20px"><h1>Fish market prices climb before the holidays</h1><p>The auction opened early on Monday.</p><div style="background:#f4f1ea;padding:18px;border-radius:8px">Subscribe to keep reading. <button>Subscribe</button></div></main></body>',
  [FINAL.ferry]: '<!doctype html><body style="font-family:system-ui;margin:0"><div style="background:#00695c;color:#fff;padding:14px 22px;font-weight:700">Quay Ferries</div><main style="max-width:640px;margin:24px auto;padding:0 20px"><h1>Winter timetable</h1><table border="1" cellpadding="6"><tr><th>Leaves</th><th>Arrives</th></tr><tr><td>07:10</td><td>07:40</td></tr><tr><td>08:30</td><td>09:00</td></tr></table></main></body>',
};

/** A server-side fetch that uses the real checks of `safeFetch`, against `PAGES` instead of the network. */
export function fixtureFetch(pages = PAGES, { asked = [] } = {}) {
  const transport = async (url) => {
    asked.push(url.href);
    if (/^https:\/\/pics\.example\//.test(url.href)) {
      const c = url.href.length * 7 % 200;
      return { status: 200, headers: { 'content-type': 'image/png' }, body: png(600, 360, [600, 360], [[c, 90, 140], [40, c, 120], [200, 140, c]]) };
    }
    const page = pages[url.href];
    if (!page) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    return { status: page.status, headers: page.headers, body: Buffer.from(page.body || '') };
  };
  // Every invented host resolves to a public documentation-free address, so that the address checks run as in use.
  const resolver = (host, options, done) => done(null, [{ address: '93.184.216.34', family: 4 }]);
  return (url, options = {}) => safeFetch(url, { ...options, transport, resolver });
}

const LETTERS = new Set([SUBSTACK_TITLE, BREVO_TITLE, DIGEST_TITLE]);
/** The stand-in sorter for these mails: the three letters are newsletters, the rest ordinary mail. */
export function sortReadingPaneMail({ prompt }) {
  let request;
  try { request = JSON.parse(prompt); } catch { return { tokens: [10, 10], text: '{}' }; }
  if (!request.mails) return { tokens: [10, 10], text: '{"items":[]}' };
  return { tokens: [200, 100], text: JSON.stringify({ items: request.mails.map(({ n, subject }) => (LETTERS.has(subject)
    ? { n, group: 'news', line: 'A letter.' } : { n, group: 'good', line: 'An ordinary mail.' })) }) };
}
