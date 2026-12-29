/** A real browser for tests, through Chrome's debugging port. Tests that need it are skipped where Chrome is missing. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((file) => file && existsSync(file));

export const NO_BROWSER = CHROME ? false : 'Chrome is not installed here';

const KEY_CODES = { PageUp: 33, PageDown: 34, Enter: 13, Escape: 27, Tab: 9, ' ': 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Backspace: 8 };

/** @param {{ flags?: string[] }} [options]   More flags for Chrome, such as a file in place of the microphone */
export async function openBrowser({ flags = [] } = {}) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'counterphase-chrome-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--use-mock-keychain', '--password-store=basic', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', ...flags, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ended = new Promise((resolve) => chrome.once('exit', resolve));
  const address = await new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => {
      // Left running, it would keep the whole test file from ending.
      chrome.kill('SIGKILL');
      reject(new Error('Chrome did not start'));
    }, 20_000);
    chrome.stderr.on('data', (chunk) => {
      text += chunk;
      const found = /DevTools listening on (ws:\S+)/.exec(text);
      if (!found) return;
      clearTimeout(timer);
      resolve(found[1]);
    });
  });
  const browser = await connectBrowser(address);
  return {
    page: browser.page,
    async close() {
      // It can also hang on its way out.
      const timer = setTimeout(() => chrome.kill('SIGKILL'), 10_000);
      await browser.quit().catch(() => chrome.kill());
      await ended;
      clearTimeout(timer);
      // A helper of Chrome can live a little longer and hold this open, and then the test file never ends.
      chrome.stderr.destroy();
      browser.disconnect();
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    },
  };
}

export async function connectBrowser(address) {
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let seq = 0;
  const waiting = new Map();
  const listeners = new Set();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    const entry = waiting.get(message.id);
    if (!entry) return listeners.forEach((listener) => listener(message));
    waiting.delete(message.id);
    return message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result);
  };
  // Chrome can end by itself on a busy computer. Nobody answers after that, and the test file would wait for ever.
  const isGone = () => new Error('Chrome ended during the test');
  socket.onclose = () => {
    for (const { reject } of waiting.values()) reject(isGone());
    waiting.clear();
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(isGone());
      seq += 1;
      const id = seq;
      const timer = setTimeout(() => {
        if (!waiting.delete(id)) return;
        reject(new Error(`CDP ${method} timed out after 30000ms`));
      }, 30_000);
      timer.unref?.();
      waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    async page(url, { width = 1440, height = 900, isDark = false, isPhone = width < 600, scale = 1, reduceMotion = true, before = '', targetId } = {}) {
      targetId ??= (await send('Target.createTarget', { url: 'about:blank' })).targetId;
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const call = (method, params) => send(method, params, sessionId);
      const problems = [];
      const pageListeners = [];
      const listen = (fn) => {
        pageListeners.push(fn);
        listeners.add(fn);
        return () => listeners.delete(fn);
      };
      listen((message) => {
        if (message.sessionId !== sessionId) return;
        if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
        if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push(`${message.params.entry.text} ${message.params.entry.url || ''}`);
        if (message.method === 'Page.javascriptDialogOpening') {
          problems.push(`Unexpected ${message.params.type} dialog: ${message.params.message || '(no message)'}`);
        }
      });
      const on = (method, fn) => listen((message) => {
        if (message.sessionId === sessionId && message.method === method) fn(message.params);
      });
      await Promise.all(['Page', 'Runtime', 'Log'].map((name) => call(`${name}.enable`)));
      const resize = (nextWidth, nextHeight, phone = nextWidth < 600) =>
        call('Emulation.setDeviceMetricsOverride', { width: nextWidth, height: nextHeight, deviceScaleFactor: scale, mobile: phone });
      await resize(width, height, isPhone);
      await call('Emulation.setFocusEmulationEnabled', { enabled: true });
      const media = (features) => call('Emulation.setEmulatedMedia', { features: Object.entries(features).map(([name, value]) => ({ name, value })) });
      await media({ 'prefers-color-scheme': isDark ? 'dark' : 'light', ...(reduceMotion ? { 'prefers-reduced-motion': 'reduce' } : {}) });
      if (before) await call('Page.addScriptToEvaluateOnNewDocument', { source: before });

      async function run(code, ...args) {
        const expression = typeof code === 'function' ? `(${code})(...${JSON.stringify(args)})` : code;
        const answer = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
        if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
        return answer.result.value;
      }
      async function until(code, ...args) {
        const end = Date.now() + 25_000;
        for (;;) {
          const value = await run(code, ...args).catch(() => null);
          if (value) return value;
          if (Date.now() > end) throw new Error(`Waited too long for ${String(code).slice(0, 160)}`);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }
      async function goTo(address) {
        await call('Page.navigate', { url: address });
        await until(() => document.readyState === 'complete');
      }
      async function reload() {
        // Navigating inside Runtime.evaluate can destroy its execution context before it replies.
        let stopNavigation;
        let stopDialogs;
        let timer;
        const navigated = new Promise((resolve, reject) => {
          stopNavigation = on('Page.frameNavigated', ({ frame }) => {
            if (!frame.parentId) resolve();
          });
          stopDialogs = on('Page.javascriptDialogOpening', ({ type }) => {
            reject(new Error(`Unexpected ${type} dialog during reload`));
          });
          timer = setTimeout(() => reject(new Error('Page did not navigate after reload')), 25_000);
        });
        try {
          await Promise.all([navigated, call('Page.reload')]);
        } finally {
          stopNavigation();
          stopDialogs();
          clearTimeout(timer);
        }
        await until(() => document.readyState === 'complete');
      }
      const point = (selector) =>
        until((css) => {
          const element = [...document.querySelectorAll(css)].find((one) => one.getClientRects().length);
          if (!element) return null;
          element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          const box = element.getBoundingClientRect();
          return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }, selector);
      const page = {
        call, run, until, goTo, reload, problems, media, on,
        /** The page hears of it a little later, and that closes an open menu. */
        async resize(nextWidth, nextHeight, phone) {
          await resize(nextWidth, nextHeight, phone);
          // A page in the background draws nothing, so there is an end to the waiting.
          await run(() => new Promise((resolve) => { setTimeout(resolve, 500); requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))); }));
        },
        /** A real click, so that something in front of the element gets it instead. */
        async click(selector) {
          const { x, y } = await point(selector);
          for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
        },
        async press(key, { meta = false, shift = false, ctrl = false, alt = false } = {}) {
          const text = key.length === 1 && !meta && !ctrl && !alt ? key : key === 'Enter' ? '\r' : undefined;
          const common = {
            key, modifiers: (alt ? 1 : 0) + (ctrl ? 2 : 0) + (meta ? 4 : 0) + (shift ? 8 : 0),
            code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : key,
            windowsVirtualKeyCode: KEY_CODES[key] || key.toUpperCase().charCodeAt(0),
          };
          await call('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...common });
          await call('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
        },
        type: (text) => call('Input.insertText', { text }),
        async picture(file) {
          const { data } = await call('Page.captureScreenshot', { format: 'png' });
          await fs.writeFile(file, Buffer.from(data, 'base64'));
        },
        close: () => {
          pageListeners.forEach((fn) => listeners.delete(fn));
          return send('Target.closeTarget', { targetId });
        },
      };
      if (url) await goTo(url);
      return page;
    },
    quit: () => send('Browser.close'),
    disconnect: () => socket.close(),
  };
}
