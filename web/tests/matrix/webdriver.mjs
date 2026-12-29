/** Zero-dependency W3C WebDriver client built on Node's built-in fetch. */
import { spawn } from 'node:child_process';
import net from 'node:net';

async function wdFetch(baseUrl, pathname, { method = 'GET', body } = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}${pathname}`;
  const response = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON error body from driver
  }
  if (!response.ok) {
    const errVal = json?.value;
    const msg = errVal?.message || errVal?.error || text || `HTTP ${response.status}`;
    const err = new Error(`WebDriver ${method} ${pathname} failed (${response.status}): ${msg}`);
    err.status = response.status;
    err.wdError = errVal?.error || '';
    err.wdMessage = errVal?.message || '';
    throw err;
  }
  return json?.value;
}

/** Build W3C capabilities for a given browser name. */
export function capabilitiesFor(browser, { scheme = 'light', width = 1280, height = 800 } = {}) {
  const name = browser.toLowerCase();
  if (name === 'safari') {
    return { alwaysMatch: { browserName: 'safari' } };
  }
  if (name === 'firefox') {
    return {
      alwaysMatch: {
        browserName: 'firefox',
        'moz:firefoxOptions': {
          args: ['-headless', `--width=${width}`, `--height=${height}`],
          prefs: {
            'ui.systemUsesDarkTheme': scheme === 'dark' ? 1 : 0,
            'layout.css.prefers-color-scheme.content-override': scheme === 'dark' ? 0 : 1,
          },
        },
      },
    };
  }
  if (name === 'edge') {
    return {
      alwaysMatch: {
        browserName: 'MicrosoftEdge',
        'ms:edgeOptions': {
          args: [
            '--headless=new',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-extensions',
            '--use-mock-keychain',
            '--password-store=basic',
            `--window-size=${width},${height}`,
            ...(process.env.MATRIX_EDGE_PROXY ? [`--proxy-server=${process.env.MATRIX_EDGE_PROXY}`, '--proxy-bypass-list=<-loopback>'] : []),
          ],
        },
      },
    };
  }
  // Default: Chrome via chromedriver
  return {
    alwaysMatch: {
      browserName: 'chrome',
      'goog:chromeOptions': {
        args: [
          '--headless=new',
          '--use-mock-keychain',
          '--password-store=basic',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-extensions',
          `--window-size=${width},${height}`,
        ],
      },
    },
  };
}

/** Open a W3C WebDriver session. */
export async function createWebDriverSession(driverUrl, capabilities) {
  const result = await wdFetch(driverUrl, '/session', {
    method: 'POST',
    body: { capabilities },
  });
  const sessionId = result?.sessionId;
  if (!sessionId) throw new Error('WebDriver did not return a sessionId');

  const session = {
    driverUrl,
    sessionId,
    capabilities: result.capabilities || {},

    navigate: (url) => wdFetch(driverUrl, `/session/${sessionId}/url`, { method: 'POST', body: { url } }),

    executeScript: (fnOrScript, args = []) => {
      const script = typeof fnOrScript === 'function' ? `return (${fnOrScript}).apply(null, arguments);` : fnOrScript;
      return wdFetch(driverUrl, `/session/${sessionId}/execute/sync`, { method: 'POST', body: { script, args } });
    },

    setWindowRect: ({ width, height, x, y }) =>
      wdFetch(driverUrl, `/session/${sessionId}/window/rect`, {
        method: 'POST',
        body: {
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(x !== undefined ? { x } : {}),
          ...(y !== undefined ? { y } : {}),
        },
      }),

    getWindowRect: () => wdFetch(driverUrl, `/session/${sessionId}/window/rect`),

    async screenshot() {
      const b64 = await wdFetch(driverUrl, `/session/${sessionId}/screenshot`);
      return Buffer.from(b64, 'base64');
    },

    /** Best-effort Chromium vendor CDP command (supported by chromedriver / msedgedriver). */
    async tryChromiumCdp(cmd, params = {}) {
      for (const prefix of ['chromium', 'goog', 'ms']) {
        try {
          return await wdFetch(driverUrl, `/session/${sessionId}/${prefix}/send_command_and_get_result`, {
            method: 'POST',
            body: { cmd, params },
          });
        } catch {
          // Try next vendor prefix
        }
      }
      return null;
    },

    async close() {
      await wdFetch(driverUrl, `/session/${sessionId}`, { method: 'DELETE' }).catch(() => {});
    },
  };
  return session;
}

/** Pick an ephemeral localhost port. */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Start local safaridriver on a free port and return { driverUrl, close }. Stops only its own PID. */
export async function startSafariDriver(port) {
  const chosenPort = port || await findFreePort();
  const child = spawn('/usr/bin/safaridriver', ['-p', String(chosenPort)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const driverUrl = `http://127.0.0.1:${chosenPort}`;

  const deadline = Date.now() + 10_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`safaridriver exited (${child.exitCode}): ${stderr.trim()}`);
    }
    try {
      const res = await fetch(`${driverUrl}/status`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // Not listening yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    child.kill('SIGTERM');
    throw new Error(`safaridriver did not become ready on port ${chosenPort}: ${stderr.trim()}`);
  }

  return {
    driverUrl,
    pid: child.pid,
    async close() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}
