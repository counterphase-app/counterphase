/** Unified browser driver for the matrix runner: CDP (Chrome + emulated phones) and W3C WebDriver (Safari, Firefox, Edge, Chrome). */
import fs from 'node:fs/promises';
import { openBrowser } from '../browser.mjs';
import { capabilitiesFor, createWebDriverSession, startSafariDriver } from './webdriver.mjs';

export const EMULATED_DEVICES = Object.freeze({
  'iphone-emulated': {
    label: 'iPhone Safari (emulated, Blink)',
    shortName: 'iphone-emulated',
    isEmulated: true,
    defaultSizes: [390],
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    scale: 2,
    touch: true,
  },
  'android-emulated': {
    label: 'Android Chrome (emulated, Blink)',
    shortName: 'android-emulated',
    isEmulated: true,
    defaultSizes: [390],
    userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    scale: 2,
    touch: true,
  },
});

const TOKEN_KEY = 'counterphase.web.server.token.v1';

const CONSOLE_CAPTURE_SCRIPT = `(() => {
  if (window.__matrixHooked) return;
  window.__matrixHooked = true;
  window.__matrixErrors = [];
  const orig = console.error.bind(console);
  console.error = (...args) => {
    window.__matrixErrors.push(args.map((a) => (typeof a === 'string' ? a : (a?.message || String(a)))).join(' '));
    return orig(...args);
  };
  window.addEventListener('error', (e) => {
    window.__matrixErrors.push(e.message || String(e.error || 'Window error'));
  });
  window.addEventListener('unhandledrejection', (e) => {
    window.__matrixErrors.push(String(e.reason?.message || e.reason || 'Unhandled rejection'));
  });
})();`;

const DIMENSIONS = {
  1280: { width: 1280, height: 800, isPhone: false },
  390: { width: 390, height: 844, isPhone: true },
};

export function dimensionsFor(size) {
  return DIMENSIONS[size] || { width: Number(size), height: Number(size) < 600 ? 844 : 800, isPhone: Number(size) < 600 };
}

/** Detect Safari's "Allow Remote Automation" / RWIApplication block so we stop cleanly without retrying. */
export function isSafariAutomationError(err) {
  const msg = String(err?.message || err?.wdMessage || '');
  return /Allow Remote Automation|Remote Automation|RWIApplication|Could not create a session.*Safari|session not created.*Safari/i.test(msg);
}

/** Open a CDP-backed matrix driver (Chrome desktop or emulated phone). */
export async function openCdpDriver({ profile = 'chrome' } = {}) {
  const device = EMULATED_DEVICES[profile] || null;
  const browser = await openBrowser();

  return {
    mode: 'cdp',
    profile,
    label: device ? device.label : 'Mac Chrome (CDP)',
    isEmulated: Boolean(device),
    canCaptureConsoleErrors: true,
    schemeMethod: 'cdp-emulation',

    async visit({ url, token, size, scheme, readyFn }) {
      const { width, height, isPhone } = dimensionsFor(size);
      const before = [
        CONSOLE_CAPTURE_SCRIPT,
        token ? `try { sessionStorage.setItem(${JSON.stringify(TOKEN_KEY)}, ${JSON.stringify(token)}); } catch {}` : '',
      ].filter(Boolean).join('\n');

      // Open about:blank first so UA and touch emulation are active before the first navigation.
      const mobile = device ? true : isPhone;
      const page = await browser.page('about:blank', {
        width,
        height,
        isDark: scheme === 'dark',
        isPhone: mobile,
        scale: mobile ? (device?.scale || 2) : 1,
        reduceMotion: true,
        before,
      });

      try {
        if (device?.userAgent) {
          await page.call('Emulation.setUserAgentOverride', {
            userAgent: device.userAgent,
            platform: profile === 'iphone-emulated' ? 'iPhone' : 'Linux armv8l',
          });
        }
        if (device?.touch) {
          await page.call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        }

        await page.goTo(url);
        if (readyFn) await page.until(readyFn);
        // Wait two animation frames so layout and theme settle before measurements and screenshot.
        await page.run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

        return {
          run: (fn, ...args) => page.run(fn, ...args),
          async consoleErrors() {
            const hooked = await page.run(() => Array.isArray(window.__matrixErrors) ? window.__matrixErrors : []).catch(() => []);
            return [...new Set([...page.problems, ...hooked])];
          },
          screenshot: (filePath) => page.picture(filePath),
          close: () => page.close().catch(() => {}),
        };
      } catch (err) {
        await page.close().catch(() => {});
        throw err;
      }
    },

    close: () => browser.close(),
  };
}

/** Open a W3C WebDriver-backed matrix driver (Safari, Firefox, Edge, or remote Chrome). */
export async function openWebDriver({ browser, driverUrl, scheme = 'light', size = 1280 } = {}) {
  let ownedSafari = null;
  let effectiveUrl = driverUrl;
  if (!effectiveUrl && browser === 'safari') {
    ownedSafari = await startSafariDriver();
    effectiveUrl = ownedSafari.driverUrl;
  }
  if (!effectiveUrl) {
    throw new Error(`--driver-url is required for WebDriver browser "${browser}"`);
  }

  let currentScheme = scheme;
  const { width, height } = dimensionsFor(size);
  let session;
  try {
    session = await createWebDriverSession(effectiveUrl, capabilitiesFor(browser, { scheme: currentScheme, width, height }));
  } catch (err) {
    if (ownedSafari) await ownedSafari.close();
    if (browser === 'safari' && isSafariAutomationError(err)) {
      err.isSafariRemoteAutomationBlocked = true;
    }
    throw err;
  }

  // Track which origins already have the sessionStorage token seeded in this session.
  const seededOrigins = new Set();

  async function ensureScheme(nextScheme, nextSize) {
    const dim = dimensionsFor(nextSize);
    if (browser === 'chrome' || browser === 'edge') {
      const ok = await session.tryChromiumCdp('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: nextScheme }],
      });
      if (dim.isPhone) {
        await session.tryChromiumCdp('Emulation.setDeviceMetricsOverride', {
          width: dim.width,
          height: dim.height,
          mobile: true,
          deviceScaleFactor: 2,
        });
      } else {
        await session.tryChromiumCdp('Emulation.clearDeviceMetricsOverride', {});
        await session.setWindowRect({ width: dim.width, height: dim.height }).catch(() => {});
      }
      return ok ? 'webdriver-cdp' : 'window-only';
    }
    if (browser === 'firefox' && nextScheme !== currentScheme) {
      // Restart Firefox session with the new prefers-color-scheme pref.
      await session.close();
      seededOrigins.clear();
      currentScheme = nextScheme;
      session = await createWebDriverSession(effectiveUrl, capabilitiesFor('firefox', { scheme: currentScheme, width: dim.width, height: dim.height }));
      return 'firefox-pref';
    }
    await session.setWindowRect({ width: dim.width, height: dim.height }).catch(() => {});
    return browser === 'firefox' ? 'firefox-pref' : 'system-default';
  }

  return {
    mode: 'webdriver',
    profile: browser,
    label: `${browser[0].toUpperCase()}${browser.slice(1)} (WebDriver)`,
    isEmulated: false,
    canCaptureConsoleErrors: false,
    schemeMethod: browser === 'firefox' ? 'firefox-pref' : (browser === 'chrome' || browser === 'edge') ? 'webdriver-cdp' : 'system-default',

    async visit({ url, token, size: nextSize, scheme: nextScheme, readyFn }) {
      const method = await ensureScheme(nextScheme, nextSize);
      const parsed = new URL(url);

      if (token && !seededOrigins.has(parsed.origin)) {
        await session.navigate(`${parsed.origin}/what-it-does`);
        await session.executeScript((key, val) => {
          sessionStorage.setItem(key, val);
        }, [TOKEN_KEY, token]);
        seededOrigins.add(parsed.origin);
      }

      await session.navigate(url);

      // Wait for readyState === complete and readyFn
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        const ready = await session.executeScript(() => document.readyState === 'complete').catch(() => false);
        if (ready) {
          if (!readyFn) break;
          const ok = await session.executeScript(readyFn).catch(() => false);
          if (ok) break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      return {
        schemeMethod: method,
        run: (fn, ...args) => session.executeScript(fn, args),
        consoleErrors: async () => null, // WebDriver classic has no cross-browser console error stream
        async screenshot(filePath) {
          const buf = await session.screenshot();
          await fs.writeFile(filePath, buf);
        },
        close: async () => {},
      };
    },

    async close() {
      await session?.close();
      await ownedSafari?.close();
    },
  };
}
