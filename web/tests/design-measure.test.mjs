// Measures the designed app against values taken from the design reference
// (design/counterphase-design/styles.css and the PROMPT-4 bundle). Offline and synthetic:
// the parity fixture world, a stand-in writer and headless Chrome with the network blocked.
// The pictures themselves come from web/tests/design-pairs.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHROME, openBrowser } from './browser.mjs';
import { BROWSER_FLAGS, STATES, captureApp } from './design-pairs.mjs';
import { STORIES, startParityWorld } from './production-parity-fixture.mjs';

const THEMES = ['Paper', 'Mist', 'Ink', 'Harbour'];
const near = (actual, expected, label, slack = 1) =>
  assert.ok(Math.abs(actual - expected) <= slack, `${label}: ${actual} instead of ${expected}`);

// Runs in the page: boxes, type and colour of the first match of each selector.
const MEASURE = `(selectors) => {
  const out = {};
  for (const [name, selector] of Object.entries(selectors)) {
    const node = [...document.querySelectorAll(selector)].find(item => item.getClientRects().length);
    if (!node) { out[name] = null; continue; }
    const box = node.getBoundingClientRect(), style = getComputedStyle(node);
    out[name] = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height),
      size: parseFloat(style.fontSize), weight: Number(style.fontWeight), radius: parseFloat(style.borderTopLeftRadius),
      border: parseFloat(style.borderTopWidth), color: style.color };
  }
  return out;
}`;

// Runs in the page: contrast of text against the colour actually painted behind it.
const CONTRAST = `(selectors) => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = colour => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = colour; pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
  const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)];
  const backdrop = node => {
    const layers = [];
    for (let item = node; item; item = item.parentElement) {
      const colour = rgba(getComputedStyle(item).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
      if (colour[3] >= 1) break;
    }
    return layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255]);
  };
  const light = rgb => { const [r, g, b] = rgb.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const out = [];
  for (const [name, selector] of Object.entries(selectors)) {
    for (const node of document.querySelectorAll(selector)) {
      if (!node.getClientRects().length || !node.textContent.trim() || getComputedStyle(node).visibility === 'hidden') continue;
      const back = backdrop(node), text = over(rgba(getComputedStyle(node).color), back);
      out.push({ name, text: node.textContent.trim().slice(0, 30), ratio: Math.round(ratio(text, back) * 100) / 100 });
    }
  }
  return out;
}`;

const inPage = (source, argument) => new Function(`return () => (${source})(${JSON.stringify(argument)})`)();

async function measure(t, browser, id, selectors, { theme = 'Mist', width = 1440, height = 900, source = MEASURE, world = {} } = {}) {
  const [, , fixture, route, steps] = STATES.find(state => state[0] === id);
  const server = await startParityWorld(t, { ...fixture, ...world });
  await server.call('brief/choices', { gettingStartedHidden: true });
  return captureApp(browser, server, route, steps, theme, width, height, null, inPage(source, selectors));
}

test('the designed app keeps the reference geometry and type at 1440 in Mist', { skip: !CHROME, timeout: 240000 }, async t => {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());

  const feed = await measure(t, browser, 'story-open', {
    nav: '.route-design-header nav.nav', navButton: '.route-design-header nav.nav > button',
    list: '.feed-col.is-list', title: '.feed-col.is-list h1', rail: '.route-design-rail', panelButton: '.hd .panel-toggle',
    reader: '.route-feed-reader', readerTitle: '.route-feed-reader .detail-title',
  });
  // .hd .nav: centred pill, 48 high with 40 px buttons (styles.css .nav / .nav button).
  near(feed.nav.x, 505, 'header pill left'); near(feed.nav.y, 12, 'header pill top');
  near(feed.nav.w, 431, 'header pill width', 2); near(feed.nav.h, 48, 'header pill height');
  near(feed.navButton.h, 40, 'header button height');
  // Closed, the panel leaves no rail, only a 38 px button in the top bar (design of 21 December);
  // .lp.feed is 600; the reader card starts 16 after the list with radius 24.
  assert.equal(feed.rail, null, 'no rail while the panel is closed'); near(feed.panelButton.w, 38, 'panel button width, the same as the settings gear');
  near(feed.list.x, 0, 'Feed list left'); near(feed.list.w, 600, 'Feed list width');
  near(feed.reader.x, 616, 'Feed reader left'); near(feed.reader.radius, 24, 'reader radius'); near(feed.reader.border, 1, 'reader border');
  // .lp h1: 32/600 at the 28 px content edge.
  near(feed.title.size, 32, 'Feed title size'); assert.equal(feed.title.weight, 600); near(feed.title.x, 28, 'Feed title left');
  near(feed.readerTitle.size, 28, 'reader title size'); assert.equal(feed.readerTitle.weight, 600);

  const mail = await measure(t, browser, 'message-open-cards', {
    list: '.feed-col.is-list', title: '.feed-col.is-list h1', card: '.item-list > .pc.ml',
    next: '.item-list > .pc.ml + .pc.ml', reader: '.route-mail-reader', column: '.route-mail-reader .reader-in',
    readerTitle: '.route-mail-reader .detail-title',
  });
  // .lp is 424 in Mail; Inbox 30/700; cards .pc.ml radius 22, 14 apart; the reading column is 640.
  near(mail.list.w, 424, 'Mail list width'); near(mail.title.x, 28, 'Mail title left');
  near(mail.title.size, 30, 'Inbox size'); assert.equal(mail.title.weight, 700);
  near(mail.card.x, 28, 'Mail card left'); near(mail.card.radius, 22, 'Mail card radius'); near(mail.card.border, 1, 'Mail card border');
  near(mail.next.y - (mail.card.y + mail.card.h), 14, 'gap between Mail cards');
  near(mail.reader.x, 440, 'Mail reader left'); near(mail.column.w, 640, 'Mail reading column');
  near(mail.readerTitle.size, 28, 'Mail reader title size'); assert.equal(mail.readerTitle.weight, 600);

  const brief = await measure(t, browser, 'brief', {
    date: '.memo .bh-date', time: '.memo .bl-text b, .memo .bl-text strong', cite: '.memo .bl-text .cite', ink: '.memo .bh-date',
  }, {
    // Mail is a row under Waiting for you and never in the lead, so a story carries the time.
    world: { stories: STORIES.map((story, n) => (n ? story : { ...story, body: story.body.replaceAll('each morning', 'at 07:30') })) },
  });
  // Test 8: the header date is 38/600; times in the lead are 600; citations take the ink colour, not the type colour.
  near(brief.date.size, 38, 'Brief date size'); assert.equal(brief.date.weight, 600);
  assert.equal(brief.time.weight, 600, 'Brief times are bold');
  assert.equal(brief.cite.color, brief.ink.color, 'citations use the ink colour');
});

test('selected tabs and text stay readable in every theme', { skip: !CHROME, timeout: 240000 }, async t => {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const selected = {
    header: '.route-design-header nav.nav > button.on',
    segment: ".feed-col .switch-tabs [aria-pressed=\"true\"], .feed-col .seg [aria-selected=\"true\"]",
  };
  const text = {
    title: '.feed-col h1', rowTitle: '.lp .pc h3, .lp .pc .t1, .lp .row .t1', meta: '.lp .pc .src, .lp .pc .mt',
    tabs: '.route-design-header nav.nav > button, .feed-col .switch-tabs button', reader: '.route-feed-reader p',
  };
  for (const theme of THEMES) {
    const results = await measure(t, browser, 'story-open', { ...selected, ...text }, { theme, source: CONTRAST });
    for (const name of Object.keys(selected)) {
      const tab = results.find(result => result.name === name);
      assert.ok(tab, `${theme}: no selected ${name} tab`);
      assert.ok(tab.ratio >= 3, `${theme}: selected ${name} tab "${tab.text}" at ${tab.ratio}:1`);
    }
    const low = results.filter(result => result.name in text && result.ratio < 4.5);
    assert.deepEqual(low, [], `${theme}: text under 4.5:1`);
    assert.ok(results.filter(result => result.name in text).length > 10, `${theme}: too little text measured`);
  }
});

// Second parity pass: list edges, headings, card marks, phone edges, Lower priority rows, the sorting line, Settings.
test('lists, headings and Settings keep the second-pass measures', { skip: !CHROME, timeout: 300000 }, async t => {
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());

  // styles.css .lst / .g1 / .pcs / .lgo: Don't miss right under the filter row, cards 564 wide, marks 40 and 32.
  const feed = await measure(t, browser, 'feed', {
    heading: '.priority-list > h2.g1', header: '.priority-list-head', hero: '.pcs > .pc.hero', half: '.pcs > .pc.half',
    heroMark: '.pc.hero .pch > :first-child', halfMark: '.pc.half .pch > :first-child', knowing: '.priority-list > h2.g2',
  });
  near(feed.heading.x, 28, 'Don’t miss left'); near(feed.heading.y - (feed.header.y + feed.header.h), 14, 'Don’t miss gap below Feed controls', 3);
  near(feed.hero.x, 28, 'hero card left'); near(feed.hero.w, 564, 'hero card width'); near(feed.hero.y - feed.heading.y, 52, 'hero card gap from heading', 2);
  near(feed.heroMark.w, 40, 'hero source mark'); near(feed.heroMark.radius, 12, 'hero source mark radius');
  near(feed.halfMark.w, 32, 'half card source mark'); near(feed.halfMark.radius, 10, 'half card source mark radius');
  near(feed.knowing.x, 28, 'Worth knowing left'); near(feed.knowing.size, 15, 'Worth knowing size');

  // Phone: .lp is 16 px in at 390 and the list starts right under the filter row.
  const phone = await measure(t, browser, 'feed', { heading: '.priority-list > h2.g1', header: '.priority-list-head', hero: '.pcs > .pc.hero', title: '.feed-col h1' }, { width: 390, height: 844 });
  near(phone.title.x, 16, 'phone Feed title left'); near(phone.heading.x, 16, 'phone Don’t miss left'); near(phone.heading.y - (phone.header.y + phone.header.h), 14, 'phone Don’t miss gap below Feed controls', 3);
  near(phone.hero.x, 16, 'phone hero left'); near(phone.hero.w, 358, 'phone hero width');
  const phoneMail = await measure(t, browser, 'mail-cards', { card: '.item-list > .pc.ml' }, { width: 390, height: 844 });
  near(phoneMail.card.x, 16, 'phone Mail card left'); near(phoneMail.card.w, 358, 'phone Mail card width');

  // Mail: Needs a reply is .g1 (21 px, 4 px in); Worth knowing and Newsletters are .g2 (15 px, 4 px in, no margin).
  const mail = await measure(t, browser, 'mail-knowing', {
    reply: '.item-group > .group-head .group-title', knowing: '.mail-category-heading', shelf: '.mail-shelf > h3',
  });
  near(mail.reply.size, 21, 'Needs a reply size'); near(mail.reply.x, 32, 'Needs a reply left');
  near(mail.knowing.x, 28, 'Mail Worth knowing left'); near(mail.knowing.size, 15, 'Mail Worth knowing size');
  near(mail.shelf.size, 15, 'Newsletters size'); assert.equal(mail.shelf.weight, 600);

  // Glance has one edge (the shadow ring), Agenda's Today sits level with Tomorrow.
  const glance = await measure(t, browser, 'glance', { panel: '.route-design-glance > .ask' });
  assert.equal(glance.panel.border, 0, 'Glance panel border');
  const agenda = await measure(t, browser, 'agenda', { today: '.cal-agenda.ag h2' });
  near(agenda.today.y, 219, 'Agenda Today top', 2);

  // Settings: styles.css .lp 296 wide, .lh 32 / 600, options 40 high.
  const settings = await measure(t, browser, 'settings', { nav: '.settings-nav', title: '.settings-nav h1', option: '.settings-sections button' });
  near(settings.nav.w, 296, 'Settings column'); near(settings.title.size, 32, 'Settings title'); assert.equal(settings.title.weight, 600);
  near(settings.title.y, 90, 'Settings title top'); near(settings.option.h, 40, 'Settings option height');
});

test('Lower priority rows and the sorting line stay quiet', { skip: !CHROME, timeout: 240000 }, async t => {
  const { startListWorld } = await import('./list-presentation-fixture.mjs');
  const browser = await openBrowser({ flags: BROWSER_FLAGS });
  t.after(() => browser.close());
  const server = await startListWorld(t);
  const open = async page => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await page.run(() => document.querySelectorAll('.feed-col details.priority-lower').forEach(node => { node.open = true; }));
  };
  const probe = `(() => { const pick = s => [...document.querySelectorAll(s)].find(n => n.getClientRects().length);
    const box = n => n && { h: Math.round(n.getBoundingClientRect().height), x: Math.round(n.getBoundingClientRect().x), size: parseFloat(getComputedStyle(n).fontSize), color: getComputedStyle(n).color, bg: getComputedStyle(n).backgroundColor };
    const line = pick('.sst');
    return { row: box(pick('.priority-lower > .it.lo')), mark: box(pick('.priority-lower > .it.lo .lgo')), title: box(pick('.priority-lower > .it.lo .tt1')),
      line: line && { warn: line.matches('.t-warn, .t-fail'), bg: getComputedStyle(line).backgroundColor } }; })()`;
  const found = await captureApp(browser, server, 'feed', open, 'Mist', 1440, 900, null, new Function(`return () => ${probe}`)());
  // styles.css .lo: one line 44 high, a 26 px mark, the title in 14 px muted type.
  near(found.row.h, 44, 'Lower priority row height'); near(found.mark.h, 26, 'Lower priority mark');
  near(found.title.size, 14, 'Lower priority title size');
  if (found.line && !found.line.warn) assert.equal(found.line.bg, 'rgba(0, 0, 0, 0)', 'the sorting line has no box while all is well');
});
