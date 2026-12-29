import { YOUTUBE_ORIGIN } from '../src/player/youtube.js';

/** Where the app's player frame points: YouTube itself, or, at 127.0.0.1, the frame of this server under localhost. */
export const PLAYER_PATTERNS = [`${YOUTUBE_ORIGIN}/embed/*`, 'http://localhost:*/youtube-frame/*'];

// Chromium answers the production URL with a local document before any DNS or network request.
const html = (pausedError) => `<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body {margin:0;height:100%;overflow:hidden}
body {background:linear-gradient(172deg,#172831,#485750 58%,#a17c55 59%,#352d26);color:#fff;font:14px system-ui}
p {margin:0;position:absolute;inset:auto 0 0;padding:8px 12px;background:#171717cc}
</style>
<p>Open Films · Test video</p>
<script>
const origin = new URL(location.href).searchParams.get('origin');
let currentTime = Number(new URL(location.href).searchParams.get('start'));
let playerState = 1;
const duration = 120;
const tell = (event, info) => parent.postMessage(JSON.stringify({event, info}), origin);
const info = () => tell('infoDelivery', { playerState, currentTime, duration });
addEventListener('message', ({data, source, origin: sender}) => {
  if (source !== parent || sender !== origin) return;
  const message = JSON.parse(data);
  if (message.event === 'listening') return info();
  if (message.func === 'pauseVideo') {
    playerState = 2;
    const error = ${JSON.stringify(pausedError)};
    if (error !== null) setTimeout(() => tell('onError', error), 100);
  }
  if (message.func === 'playVideo') playerState = 1;
  if (message.func === 'seekTo') currentTime = message.args[0];
  info();
});
setInterval(() => {
  if (playerState === 1) currentTime += 1;
  if (currentTime >= duration) playerState = 0;
  info();
}, 1000);
</script>`;

export async function standInForYouTube(page, { error = null, pausedError = null } = {}) {
  const requests = [];
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.videoEvents = [];
    addEventListener('message', event => {
      const frame = document.querySelector('.video-stage iframe');
      if (frame && event.source === frame.contentWindow && event.origin === new URL(frame.src).origin) {
        videoEvents.push(JSON.parse(event.data));
      }
    });
  ` });
  page.on('Fetch.requestPaused', ({ requestId, request }) => {
    requests.push(request.url);
    const body = error === null ? html(pausedError) : `<!doctype html><script>
      const origin = new URL(location.href).searchParams.get('origin');
      addEventListener('message', event => {
        if (event.source === parent && event.origin === origin) {
          parent.postMessage(JSON.stringify({event:'onError', info:${error}}), origin);
        }
      });
      </script>`;
    void page.call('Fetch.fulfillRequest', {
      requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(body).toString('base64'),
    });
  });
  await page.call('Fetch.enable', { patterns: PLAYER_PATTERNS.map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
  return requests;
}

export function videoHasState(state) {
  return window.videoEvents.at(-1)?.info?.playerState === state;
}
