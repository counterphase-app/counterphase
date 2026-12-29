#!/usr/bin/env node
/**
 * Opt-in browser matrix runner (CDP + W3C WebDriver over fetch, zero dependencies).
 * Not part of `node --test`.
 *
 * Usage:
 *   node web/tests/matrix/run.mjs --browser chrome|safari|firefox|edge|iphone-emulated|android-emulated|mac-all \
 *     [--driver-url http://127.0.0.1:4444] [--out /path/to/dir] [--sizes 1280,390] [--schemes light,dark] [--append]
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { EMULATED_DEVICES, openCdpDriver, openWebDriver } from './driver.mjs';
import { openFirstUseServer, openMatrixServer } from './server.mjs';

const DEFAULT_OUT = path.join(os.homedir(), 'AI', 'ops', 'projects', 'counterphase', 'browser-matrix-2026-12-15');

const MATRIX_PAGES = [
  { id: 'brief', label: 'Brief', path: '/', server: 'main', ready: () => Boolean(document.querySelector('.brief, .brief-page, main h1, main h2')) },
  { id: 'mail', label: 'Mail', path: '/mail', server: 'main', ready: () => Boolean(document.querySelector('.item-card, .mail-head, .mail-list, .feed-col')) },
  { id: 'feed', label: 'Feed', path: '/feed', server: 'main', ready: () => Boolean(document.querySelector('.item-card, .feed-col')) },
  { id: 'calendar', label: 'Calendar', path: '/calendar', server: 'main', ready: () => Boolean(document.querySelector('.cal, .is-calendar, .cal-head')) },
  { id: 'saved', label: 'Saved', path: '/saved', server: 'main', ready: () => Boolean(document.querySelector('.item-card, .feed-col')) },
  { id: 'projects', label: 'Projects', path: '/projects', server: 'main', ready: () => Boolean(document.querySelector('.pr-section, .pr-page, .pr-card, .feed-col')) },
  { id: 'settings', label: 'Settings', path: '/settings', server: 'main', ready: () => Boolean(document.querySelector('.settings-body, .settings-sections')) },
  { id: 'what-it-does', label: 'What Counterphase can do', path: '/what-it-does', server: 'main', ready: () => Boolean(document.querySelector('.wid-page h1')) },
  { id: 'first-use', label: 'First use', path: '/', server: 'firstUse', ready: () => Boolean(document.querySelector('.start-page, .start-wrap, .start-step, main h1, h1')) },
];

const DARK_THEMES = new Set(['black', 'mocha', 'graphite', 'dark']);
const LIGHT_THEMES = new Set(['light', 'paper', 'warm']);

function parseArgs(argv) {
  const args = { browser: '', driverUrl: '', out: DEFAULT_OUT, sizes: null, schemes: ['light', 'dark'], append: false, safariBlockedReason: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--browser') args.browser = argv[++i] || '';
    else if (flag === '--driver-url') args.driverUrl = argv[++i] || '';
    else if (flag === '--out') args.out = argv[++i] || DEFAULT_OUT;
    else if (flag === '--sizes') args.sizes = (argv[++i] || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
    else if (flag === '--schemes') args.schemes = (argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--append') args.append = true;
    else if (flag === '--safari-blocked-reason') args.safariBlockedReason = argv[++i] || '';
    else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node web/tests/matrix/run.mjs --browser chrome|safari|firefox|edge|iphone-emulated|android-emulated|mac-cdp|mac-all [--driver-url URL] [--out DIR] [--sizes 1280,390] [--schemes light,dark] [--append]');
      process.exit(0);
    }
  }
  if (!args.browser) {
    console.error('Missing --browser. Expected chrome|safari|firefox|edge|iphone-emulated|android-emulated|mac-cdp|mac-all');
    process.exit(2);
  }
  return args;
}

/** Evaluated inside the browser page to inspect landmark, overflow, and theme/colors. */
function inspectPage() {
  const isVisible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    return el.getClientRects().length > 0;
  };

  const main = document.querySelector('main, [role="main"]');
  const headings = [...document.querySelectorAll('h1, h2')].filter((h) => isVisible(h) && h.textContent.trim().length > 0);
  const headingText = headings[0]?.textContent.trim().slice(0, 80) || '';
  const hasLandmark = Boolean((main && isVisible(main)) || headingText);

  const innerWidth = window.innerWidth;
  const scrollWidth = document.documentElement.scrollWidth;
  const overflowPx = Math.max(0, scrollWidth - innerWidth);

  let offenders = [];
  if (overflowPx > 1) {
    offenders = [...document.querySelectorAll('*')]
      .filter((el) => {
        if (!isVisible(el) || el.closest('svg') || el.matches('.sr-only, option')) return false;
        const rect = el.getBoundingClientRect();
        return rect.right > innerWidth + 1 && rect.width > 0;
      })
      .slice(0, 4)
      .map((el) => {
        const id = el.id ? `#${el.id}` : '';
        const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
        return `${el.tagName.toLowerCase()}${id}${cls} (right=${Math.round(el.getBoundingClientRect().right)}px)`;
      });
  }

  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = document.documentElement.dataset.theme || '';
  const bodyBg = getComputedStyle(document.body).backgroundColor;
  const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
  const bgColor = (bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)' && bodyBg !== 'transparent') ? bodyBg : htmlBg;

  const parseRgb = (str) => {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(str || '');
    if (!m) return null;
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  };

  return {
    pathname: location.pathname,
    title: document.title,
    hasLandmark,
    hasMain: Boolean(main && isVisible(main)),
    headingText,
    innerWidth,
    scrollWidth,
    overflowPx,
    offenders,
    prefersDark,
    theme,
    bgColor,
    bgLuminance: parseRgb(bgColor),
  };
}

function evaluateCheck({ info, consoleErrors, size, scheme, schemeMethod, mode, screenshotSize }) {
  // In WebDriver (e.g. Safari on macOS), desktop windows may enforce a minimum width above 390px.
  if (mode === 'webdriver' && size <= 390 && info.innerWidth > size + 1) {
    return {
      status: 'n/a',
      reason: `n/a: window minimum (innerWidth=${info.innerWidth}px > ${size}px)`,
    };
  }

  const failures = [];

  if (Array.isArray(consoleErrors) && consoleErrors.length > 0) {
    failures.push(`console errors (${consoleErrors.length}): ${consoleErrors.slice(0, 2).join('; ')}`);
  }

  if (!info.hasLandmark) {
    failures.push('missing visible main landmark or heading');
  }

  if (size <= 390) {
    if (Math.abs(info.innerWidth - size) > 1) {
      failures.push(`viewport width mismatch (expected ${size}px, got innerWidth=${info.innerWidth}px)`);
    } else if (info.overflowPx > 1) {
      const detail = info.offenders.length ? ` [${info.offenders.join(', ')}]` : '';
      failures.push(`sideways overflow at ${size}px (+${Math.round(info.overflowPx)}px, scrollWidth=${info.scrollWidth} > innerWidth=${info.innerWidth})${detail}`);
    }
  }

  // Scheme verification: browser emulation checks matchMedia + data-theme + background luminance;
  // server app-theme (used for Safari where macOS appearance is not touched) checks data-theme + background luminance.
  const wantDark = scheme === 'dark';
  if (schemeMethod !== 'app-theme' && schemeMethod !== 'system-default' && schemeMethod !== 'window-only') {
    if (info.prefersDark !== wantDark) {
      failures.push(`prefers-color-scheme mismatch (expected ${scheme}, matchMedia dark=${info.prefersDark})`);
    }
  }
  if (!info.theme) {
    failures.push(`missing documentElement.dataset.theme (expected ${scheme})`);
  } else {
    if (wantDark && !DARK_THEMES.has(info.theme)) {
      failures.push(`expected dark theme, got data-theme="${info.theme}"`);
    }
    if (!wantDark && !LIGHT_THEMES.has(info.theme)) {
      failures.push(`expected light theme, got data-theme="${info.theme}"`);
    }
  }
  if (typeof info.bgLuminance !== 'number') {
    failures.push(`could not parse computed body background (${info.bgColor || 'empty'})`);
  } else {
    if (wantDark && info.bgLuminance > 0.35) {
      failures.push(`dark scheme background too bright (${info.bgColor}, lum=${info.bgLuminance.toFixed(2)})`);
    }
    if (!wantDark && info.bgLuminance < 0.5) {
      failures.push(`light scheme background too dark (${info.bgColor}, lum=${info.bgLuminance.toFixed(2)})`);
    }
  }

  if (!screenshotSize || screenshotSize <= 0) {
    failures.push('screenshot missing or empty');
  }

  return {
    status: failures.length === 0 ? 'pass' : 'fail',
    reason: failures.length === 0 ? 'ok' : failures.join('; '),
  };
}

function defaultSizesFor(browser) {
  if (EMULATED_DEVICES[browser]) return EMULATED_DEVICES[browser].defaultSizes;
  return [1280, 390];
}

async function runProfile({ profile, driverUrl, sizes, schemes, outDir, servers }) {
  const results = [];
  let driver;

  try {
    if (EMULATED_DEVICES[profile] || (profile === 'chrome' && !driverUrl)) {
      driver = await openCdpDriver({ profile });
    } else {
      driver = await openWebDriver({ browser: profile, driverUrl, scheme: schemes[0], size: sizes[0] });
    }
  } catch (err) {
    if (profile === 'safari' && err.isSafariRemoteAutomationBlocked) {
      console.log(`[safari] blocked: needs Marc (${err.message})`);
      for (const pageDef of MATRIX_PAGES) {
        for (const size of sizes) {
          for (const scheme of schemes) {
            results.push({
              page: pageDef.id,
              pageLabel: pageDef.label,
              browser: 'Safari (WebDriver)',
              profile: 'safari',
              isEmulated: false,
              size,
              scheme,
              status: 'blocked',
              reason: 'blocked: needs Marc (Safari Remote Automation not enabled)',
              screenshot: '',
            });
          }
        }
      }
      return { results, blockedNote: `Safari: blocked: needs Marc — ${err.message}` };
    }
    throw err;
  }

  const shotDir = path.join(outDir, 'screenshots', profile);
  await fs.mkdir(shotDir, { recursive: true });
  const usesAppTheme = driver.schemeMethod === 'system-default' || driver.schemeMethod === 'window-only';

  try {
    for (const size of sizes) {
      for (const scheme of schemes) {
        for (const pageDef of MATRIX_PAGES) {
          const srv = pageDef.server === 'firstUse' ? servers.firstUse : servers.main;
          const url = `${srv.origin}${pageDef.path}`;
          const relShot = path.posix.join('screenshots', profile, `${pageDef.id}-${size}-${scheme}.png`);
          const absShot = path.join(outDir, relShot);

          let row;
          let handle;
          try {
            if (usesAppTheme) {
              await srv.setTheme(scheme);
            }
            handle = await driver.visit({
              url,
              token: srv.token,
              size,
              scheme,
              readyFn: pageDef.ready,
            });
            const effectiveMethod = usesAppTheme ? 'app-theme' : (handle.schemeMethod || driver.schemeMethod);
            if (usesAppTheme) {
              // Wait briefly for hydrated layout theme to apply on documentElement before inspecting and shooting.
              const wantDark = scheme === 'dark';
              const deadline = Date.now() + 3000;
              while (Date.now() < deadline) {
                const currentTheme = await handle.run(() => document.documentElement.dataset.theme || '').catch(() => '');
                if ((wantDark && DARK_THEMES.has(currentTheme)) || (!wantDark && LIGHT_THEMES.has(currentTheme))) break;
                await new Promise((r) => setTimeout(r, 80));
              }
            }
            const info = await handle.run(inspectPage);
            const consoleErrors = await handle.consoleErrors();
            await handle.screenshot(absShot);
            const stat = await fs.stat(absShot).catch(() => null);
            const check = evaluateCheck({
              info,
              consoleErrors,
              size,
              scheme,
              schemeMethod: effectiveMethod,
              mode: driver.mode,
              screenshotSize: stat?.size || 0,
            });
            const lumText = typeof info.bgLuminance === 'number' ? info.bgLuminance.toFixed(2) : '?';
            const measuredTheme = `${info.theme || 'none'} (${info.bgColor || 'none'}, lum=${lumText})`;
            row = {
              page: pageDef.id,
              pageLabel: pageDef.label,
              browser: driver.label,
              profile,
              isEmulated: driver.isEmulated,
              size,
              scheme,
              schemeMethod: effectiveMethod,
              measuredTheme,
              status: check.status,
              reason: check.reason,
              screenshot: relShot,
              meta: {
                innerWidth: info.innerWidth,
                scrollWidth: info.scrollWidth,
                theme: info.theme,
                bgColor: info.bgColor,
                bgLuminance: info.bgLuminance,
                overflowPx: Math.round(info.overflowPx),
                heading: info.headingText,
                consoleErrors: consoleErrors === null ? 'n/a' : consoleErrors.length,
              },
            };
          } catch (err) {
            row = {
              page: pageDef.id,
              pageLabel: pageDef.label,
              browser: driver.label,
              profile,
              isEmulated: driver.isEmulated,
              size,
              scheme,
              schemeMethod: usesAppTheme ? 'app-theme' : driver.schemeMethod,
              measuredTheme: '—',
              status: 'fail',
              reason: `runtime error: ${err.message}`,
              screenshot: '',
            };
          } finally {
            await handle?.close();
          }

          results.push(row);
          const mark = row.status === 'pass' ? 'PASS' : row.status === 'n/a' ? 'N/A ' : 'FAIL';
          console.log(`[${profile}] ${mark} ${pageDef.id.padEnd(13)} ${String(size).padStart(4)}px ${scheme.padEnd(5)} [${row.schemeMethod}] theme=${row.measuredTheme} (innerWidth=${row.meta?.innerWidth ?? '?'}) — ${row.reason}`);
        }
      }
    }
  } finally {
    if (usesAppTheme) {
      await servers.main.setTheme('computer').catch(() => {});
      await servers.firstUse.setTheme('computer').catch(() => {});
    }
    await driver.close();
  }

  return { results, blockedNote: null };
}

function renderMarkdown({ rows, blockedNotes, generatedAt }) {
  const passCount = rows.filter((r) => r.status === 'pass').length;
  const failCount = rows.filter((r) => r.status === 'fail').length;
  const naCount = rows.filter((r) => r.status === 'n/a').length;
  const blockedCount = rows.filter((r) => r.status === 'blocked').length;

  const lines = [
    '# Counterphase Browser Matrix — 15 December 2026',
    '',
    `Generated: ${generatedAt}`,
    '',
    '## Summary',
    '',
    `- **Pass:** ${passCount}`,
    `- **Fail:** ${failCount}`,
    ...(naCount ? [`- **N/A (window minimum):** ${naCount}`] : []),
    `- **Blocked:** ${blockedCount}`,
    `- **Total cells:** ${rows.length}`,
    '',
    '> Note: iPhone Safari and Android Chrome rows run via Chrome CDP device emulation (Blink engine, not WebKit) and are marked **emulated**.',
    '',
  ];

  if (blockedNotes.length) {
    lines.push('## Blocked browsers', '');
    for (const note of blockedNotes) lines.push(`- ${note}`);
    lines.push('');
  }

  const failures = rows.filter((r) => r.status === 'fail');
  if (failures.length) {
    lines.push('## Failures', '');
    for (const f of failures) {
      lines.push(`- **${f.pageLabel}** | ${f.browser} | ${f.size}px | ${f.scheme}: ${f.reason}`);
    }
    lines.push('');
  } else {
    lines.push('## Failures', '', 'None.', '');
  }

  lines.push(
    '## Results table',
    '',
    '| Page | Browser | Size | Scheme | Method | Measured theme | Result | Reason | Screenshot |',
    '|---|---|---|---|---|---|---|---|---|',
  );

  for (const r of rows) {
    const shotCell = r.screenshot ? `[png](${r.screenshot})` : '—';
    const methodCell = r.schemeMethod || '—';
    const themeCell = String(r.measuredTheme || r.meta?.theme || '—').replace(/\|/g, '\\|');
    const cleanReason = String(r.reason || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${r.pageLabel} | ${r.browser} | ${r.size} | ${r.scheme} | ${methodCell} | ${themeCell} | ${r.status} | ${cleanReason} | ${shotCell} |`);
  }

  lines.push('');
  return lines.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await fs.mkdir(args.out, { recursive: true });

  const profiles = args.browser === 'mac-all'
    ? ['chrome', 'iphone-emulated', 'android-emulated', 'safari']
    : args.browser === 'mac-cdp'
      ? ['chrome', 'iphone-emulated', 'android-emulated']
      : [args.browser];

  console.log(`Starting synthetic servers for profiles: ${profiles.join(', ')}...`);
  const servers = {
    main: await openMatrixServer(),
    firstUse: await openFirstUseServer(),
  };

  let allRows = [];
  let blockedNotes = [];

  if (args.append) {
    try {
      const prev = JSON.parse(await fs.readFile(path.join(args.out, 'results.json'), 'utf8'));
      if (Array.isArray(prev.rows)) allRows = prev.rows;
      if (Array.isArray(prev.blockedNotes)) blockedNotes = prev.blockedNotes;
    } catch {
      // No prior results.json
    }
  }

  try {
    for (const profile of profiles) {
      const sizes = args.sizes || defaultSizesFor(profile);
      console.log(`\nRunning ${profile} (sizes=${sizes.join(',')}, schemes=${args.schemes.join(',')})...`);
      const { results, blockedNote } = await runProfile({
        profile,
        driverUrl: args.driverUrl,
        sizes,
        schemes: args.schemes,
        outDir: args.out,
        servers,
      });
      // Replace any previous rows for this same profile when appending
      allRows = allRows.filter((r) => r.profile !== profile).concat(results);
      if (blockedNote) {
        blockedNotes = blockedNotes.filter((n) => !n.startsWith(`${profile}:`) && !n.startsWith('Safari:')).concat(blockedNote);
      }
    }
    if (args.safariBlockedReason) {
      const safariRows = [];
      for (const pageDef of MATRIX_PAGES) {
        for (const size of [1280, 390]) {
          for (const scheme of args.schemes) {
            safariRows.push({
              page: pageDef.id,
              pageLabel: pageDef.label,
              browser: 'Safari (WebDriver)',
              profile: 'safari',
              isEmulated: false,
              size,
              scheme,
              status: 'blocked',
              reason: `blocked: needs Marc (${args.safariBlockedReason})`,
              screenshot: '',
            });
          }
        }
      }
      allRows = allRows.filter((r) => r.profile !== 'safari').concat(safariRows);
      blockedNotes = blockedNotes.filter((n) => !n.startsWith('Safari:')).concat(`Safari: blocked: needs Marc — ${args.safariBlockedReason}`);
    }
  } finally {
    await servers.main.close();
    await servers.firstUse.close();
  }

  const generatedAt = new Date().toISOString();
  const jsonPath = path.join(args.out, 'results.json');
  const mdPath = path.join(args.out, 'results.md');
  await fs.writeFile(jsonPath, JSON.stringify({ generatedAt, blockedNotes, rows: allRows }, null, 2));
  await fs.writeFile(mdPath, renderMarkdown({ rows: allRows, blockedNotes, generatedAt }));

  const passCount = allRows.filter((r) => r.status === 'pass').length;
  const failCount = allRows.filter((r) => r.status === 'fail').length;
  const blockedCount = allRows.filter((r) => r.status === 'blocked').length;
  console.log(`\nDone. Pass: ${passCount}, Fail: ${failCount}, Blocked: ${blockedCount}`);
  console.log(`Report: ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
