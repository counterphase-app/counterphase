/**
 * What the browser tab costs on the invented profile, in the steps of a day.
 *   node web/tests/perf/tab-measure.mjs <folder> <results.json> [steps, for example brief,places,scroll,reader,switches,idle]
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';

import { openBrowser } from '../browser.mjs';
import { startProfile, wait } from './session.mjs';

const run = promisify(execFile);
const MB = 1024 ** 2;
const [folder, results, steps = 'brief,places,scroll,reader,switches,idle', snapshots] = process.argv.slice(2);
const has = (step) => steps.split(',').includes(step);
const server = await startProfile(folder);
const browser = await openBrowser({ flags: ['--js-flags=--expose-gc', '--enable-precise-memory-info', '--disable-background-timer-throttling'] });
const token = `sessionStorage.setItem('counterphase.web.server.token.v1', ${JSON.stringify(server.token)});`;
const rows = [];

/** The page with a clock that can run faster, so that an hour of timers fits in minutes. */
const open = async (speed = 1) => {
  const page = await browser.page(`${server.origin}/`, { scale: 2, before: `${token}${speed === 1 ? '' : `for (const name of ['setTimeout', 'setInterval']) { const real = window[name].bind(window); window[name] = (work, ms = 0, ...rest) => real(work, ms >= 1000 ? ms / ${speed} : ms, ...rest); }`}` });
  await page.until(() => document.querySelector('.hd .nav [data-section], .nav-list .nav'));
  await wait(6000);
  return page;
};

/** The process of the page: what the system counts as its memory, as Chrome's own task manager shows it. */
async function footprint(pid) {
  const { stdout } = await run('/usr/bin/footprint', ['-p', String(pid), '-f', 'bytes', '--noCategories']).catch(() => ({ stdout: '' }));
  const [, bytes] = /Footprint:\s+(\d+) B/.exec(stdout) || [];
  if (bytes) return Number(bytes) / MB;
  return Number((await run('/bin/ps', ['-o', 'rss=', '-p', String(pid)])).stdout) / 1024;
}
/** The page of the app is by far the largest renderer of the Chrome that this process started. */
async function renderer() {
  const { stdout } = await run('/bin/ps', ['-axo', 'pid=,ppid=,rss=,command=']);
  const all = stdout.split('\n').map((line) => line.trim().split(/\s+/)).filter(([pid]) => pid);
  const chrome = all.find(([, parent, , ...command]) => parent === String(process.pid) && command.join(' ').includes('remote-debugging-port'))?.[0];
  return all.filter(([, parent, , ...command]) => parent === chrome && command.join(' ').includes('--type=renderer')).sort((one, other) => other[2] - one[2])[0]?.[0];
}

export function readSnapshot(text) {
  const { snapshot: { meta }, nodes, strings } = JSON.parse(text);
  const width = meta.node_fields.length;
  const at = Object.fromEntries(meta.node_fields.map((name, n) => [name, n]));
  const types = meta.node_types[0];
  const byName = new Map();
  let detached = 0;
  for (let n = 0; n < nodes.length; n += width) {
    const type = types[nodes[n + at.type]];
    const label = type === 'string' || type === 'concatenated string' ? '(string)' : type === 'object' || type === 'native' ? strings[nodes[n + at.name]].slice(0, 60) : `(${type})`;
    if (nodes[n + at.detachedness] === 2) detached += 1;
    const one = byName.get(label) || { count: 0, bytes: 0 };
    one.count += 1;
    one.bytes += nodes[n + at.self_size];
    byName.set(label, one);
  }
  const strings9 = [];
  for (let n = 0; n < nodes.length; n += width) {
    const type = types[nodes[n + at.type]];
    if (type === 'string' && nodes[n + at.self_size] > 20_000) strings9.push([strings[nodes[n + at.name]].slice(0, 40), nodes[n + at.self_size]]);
  }
  const kinds = new Map();
  for (const [start, size] of strings9) {
    const kind = start.startsWith('data:image') ? 'data:image' : start.startsWith('<') ? 'markup' : 'other';
    kinds.set(kind, (kinds.get(kind) || 0) + size);
  }
  return { detached, top: [...byName].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 25).map(([name, { count, bytes }]) => `${name} ${count} ${(bytes / MB).toFixed(1)}MB`), largeStrings: Object.fromEntries([...kinds].map(([kind, bytes]) => [kind, `${(bytes / MB).toFixed(1)}MB`])) };
}

let lastCpu = { ms: 0, at: performance.now(), requests: 0 };
/** Where the memory of the page's process is, in the words of Chrome's own memory report. */
async function allocators(page, pid) {
  const events = [];
  const stop = page.on('Tracing.dataCollected', ({ value }) => events.push(...value));
  const ended = new Promise((resolve) => { page.on('Tracing.tracingComplete', resolve); });
  await page.call('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], excludedCategories: ['*'], memoryDumpConfig: { triggers: [] } } });
  await page.call('Tracing.requestMemoryDump', { deterministic: false, levelOfDetail: 'detailed' });
  await page.call('Tracing.end');
  await ended;
  stop?.();
  const found = {};
  for (const { ph, pid: of, args } of events) {
    if (ph !== 'v' || String(of) !== String(pid)) continue;
    for (const [name, { attrs }] of Object.entries(args.dumps?.allocators || {})) {
      const bytes = parseInt(attrs?.size?.value || '0', 16);
      if (/^(?:malloc|partition_alloc|v8|blink_gc|cc|web_cache|font_caches|skia|shared_memory|discardable|gpu)$|^(?:web_cache\/[^/]+|partition_alloc\/partitions\/[^/]+|v8\/main|malloc\/allocated_objects|cc\/(?:tile_memory|image_memory))$/.test(name)) found[name] = Math.round((found[name] || 0) + bytes / MB * 10) / 10;
      if (/^cc\//.test(name) && bytes) found['cc (all)'] = Math.round(((found['cc (all)'] || 0) + bytes / MB) * 10) / 10;
    }
  }
  return Object.fromEntries(Object.entries(found).filter(([, size]) => size >= 1));
}

async function measure(page, step) {
  const cpu = await server.ask('cpu');
  const now = performance.now();
  const onServer = { serverCore: `${Math.round((cpu.ms - lastCpu.ms) / (now - lastCpu.at) * 1000) / 10}%`, seconds: Math.round((now - lastCpu.at) / 1000), serverRss: (await server.ask('memory')).rss };
  const pid = await renderer();
  const before = pid ? await footprint(pid) : 0;
  const whereBefore = await allocators(page, pid).catch((err) => String(err));
  await page.call('HeapProfiler.enable');
  await page.call('HeapProfiler.collectGarbage');
  await wait(1500);
  const { metrics } = await page.call('Performance.getMetrics');
  const value = Object.fromEntries(metrics.map(({ name, value: number }) => [name, number]));
  const images = await page.run(() => {
    const all = [...document.images];
    return { count: all.length, decodedMB: all.reduce((sum, one) => sum + one.naturalWidth * one.naturalHeight * 4, 0) / 1024 ** 2, addressMB: all.reduce((sum, one) => sum + one.src.length, 0) / 1024 ** 2 };
  });
  const row = { step, tabMB: Math.round(before), afterGcMB: Math.round(pid ? await footprint(pid) : 0), heapMB: Math.round(value.JSHeapUsedSize / MB * 10) / 10, nodes: value.Nodes, inPage: await page.run(() => document.getElementsByTagName('*').length), listeners: value.JSEventListeners, documents: value.Documents, frames: value.Frames, images: images.count, decodedMB: Math.round(images.decodedMB * 10) / 10, addressMB: Math.round(images.addressMB * 10) / 10, ...onServer };
  row.where = whereBefore;
  row.whereAfterGc = await allocators(page, pid).catch((err) => String(err));
  if (snapshots) {
    const parts = [];
    const stop = page.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => parts.push(chunk));
    await page.call('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    stop?.();
    const text = parts.join('');
    if (snapshots !== '1') await fs.writeFile(`${snapshots}-${step.replace(/\W+/g, '-')}.heapsnapshot`, text);
    Object.assign(row, readSnapshot(text));
  }
  rows.push(row);
  console.log(JSON.stringify(row));
  await fs.writeFile(results, JSON.stringify(rows, null, 1));
  lastCpu = { ...await server.ask('cpu'), at: performance.now() };
}

const go = async (page, section) => {
  await page.run((name) => (document.querySelector(`.hd .nav [data-section="${name}"], .nav-list [data-section="${name}"], [data-section="${name}"]`))?.click(), section);
  await page.until((name) => location.pathname.includes(name) || document.querySelector(`[data-section="${name}"][aria-current], [data-section="${name}"].on`), section).catch(() => {});
  await wait(1200);
};
/** Finds the part of the page that scrolls. It runs in the page. */
const FIND = `(where) => [...document.querySelectorAll(where + ', ' + where + ' *')].filter((one) => one.scrollHeight > one.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(one).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]`;
/** Down the whole list with every "Show all" pressed, as someone does who looks for something. */
async function scrollAll(page) {
  let steps = 0;
  let pixels = 0;
  let images = 0;
  for (let still = 0; still < 4 && steps < 1500;) {
    const seen = await page.run(`(async () => {
      const list = (${FIND})('[data-part="list"]');
      const box = list.getBoundingClientRect();
      const near = (one) => { const at = one.getBoundingClientRect(); return at.height && at.bottom > box.top && at.top < box.bottom; };
      let pressed = 0;
      for (const one of list.querySelectorAll('[data-action="show-whole"], details:not([open]) > summary')) if (near(one)) { one.click(); pressed += 1; }
      if (pressed) await new Promise((done) => { setTimeout(done, 300); });
      let moved = 0;
      for (let n = 0; n < 10; n += 1) {
        const from = list.scrollTop;
        list.scrollTop += list.clientHeight * 0.8;
        await new Promise((done) => { setTimeout(done, 100); });
        moved += list.scrollTop - from;
      }
      return { moved, pressed, height: list.scrollHeight, images: document.images.length };
    })()`);
    still = seen.moved < 1 && !seen.pressed ? still + 1 : 0;
    steps += 10;
    pixels = Math.max(pixels, seen.height);
    images = Math.max(images, seen.images);
  }
  return `${steps} steps, ${pixels} px, at most ${images} pictures at once`;
}
/** Reads so many items to their end, one after the other, and leaves each. */
async function openItems(page, count) {
  const seen = [];
  for (let tries = 0; seen.length < count && tries < count * 4; tries += 1) {
    const id = await page.run(`(async (seen) => {
      const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
      const row = [...document.querySelectorAll('[data-part="list"] [data-action="select-item"]')].find((one) => !seen.includes(one.dataset.id) && one.getClientRects().length);
      if (!row) {
        const list = (${FIND})('[data-part="list"]');
        if (list) list.scrollTop += list.clientHeight * 0.7;
        await pause(300);
        return '';
      }
      const { id } = row.dataset;
      row.click();
      await pause(900);
      for (let n = 0; n < 6; n += 1) {
        const text = (${FIND})('[data-part="reader"]');
        if (text) text.scrollTop += text.clientHeight * 0.9;
        await pause(150);
      }
      return id;
    })(${JSON.stringify(seen)})`);
    if (id) seen.push(id);
  }
  return seen.length;
}

try {
  let page = await open();
  await page.call('Performance.enable');
  if (has('brief')) await measure(page, 'Brief, first load');
  if (has('places')) {
    for (const section of ['feed', 'mail', 'event', 'saved', 'today']) await go(page, section);
    await measure(page, 'after Feed, Mail, Agenda, Saved');
  }
  if (has('scroll')) {
    await go(page, 'feed');
    console.log('feed', await scrollAll(page));
    await measure(page, 'whole Feed scrolled');
    await go(page, 'mail');
    console.log('mail', await scrollAll(page));
    await measure(page, 'whole Mail scrolled');
  }
  if (has('reader')) {
    await go(page, 'feed');
    console.log('opened', await openItems(page, 25));
    await go(page, 'mail');
    console.log('opened', await openItems(page, 25));
    await go(page, 'today');
    await measure(page, '50 items opened and closed');
  }
  if (has('switches')) {
    const switches = async (count) => {
      for (let n = 0; n < count; n += 1) {
        await page.run((name) => document.querySelector(`[data-section="${name}"]`)?.click(), ['feed', 'mail', 'event', 'today'][n % 4]);
        await wait(250);
      }
      await wait(1500);
    };
    await switches(40);
    await measure(page, '40 place switches');
    await switches(160);
    await measure(page, '200 place switches');
  }
  if (has('idle')) {
    if (!has('brief')) await measure(page, 'before the idle time');
    await page.call('Page.navigate', { url: 'about:blank' });
    page = await open(30);
    await page.call('Performance.enable');
    await go(page, 'feed');
    await measure(page, 'idle, start');
    await server.ask('live', 2000);
    await wait(60_000);
    await measure(page, '30 minutes idle');
    await wait(60_000);
    await measure(page, '60 minutes idle');
    await server.ask('live', 0);
  }
  console.log('server after collection', JSON.stringify(await server.ask('gc')));
  if (process.env.SERVER_HEAP) await server.ask('heap', process.env.SERVER_HEAP);
  console.log('problems', page.problems?.slice(0, 5));
} finally {
  await browser.close();
  await server.stop();
}
