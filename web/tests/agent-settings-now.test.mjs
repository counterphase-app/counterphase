/** What an agent changes at once: on the server and on the open page, with one Undo. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { NOT_APPROVED } from '../server/agents/current.mjs';
import { SETTINGS } from '../server/modules/layout/settings/table.mjs';
import { densityOf } from '../src/frame/view.js';
import { openSettings } from './agent-settings-helpers.mjs';
import { memoryStorage } from './server-tell-agent-helpers.mjs';

const brief = (state) => state.server.brief.choices;
/** What to say, and what the open page then has. */
const CASES = {
  appearance: ['dark', (state) => state.theme === state.looks.dark],
  lightLook: ['paper', (state) => state.looks.light === 'paper'],
  darkLook: ['graphite', (state) => state.looks.dark === 'graphite'],
  textSize: ['large', (state) => state.readerScale === 'large'],
  letters: ['serif', (state) => state.look.font === 'serif'],
  lineLength: ['long', (state) => state.look.width === 'wide'],
  sectionsFirst: ['saved', (state) => state.visibleSectionIds[0] === 'saved'],
  hiddenSections: ['social', (state) => !state.visibleSectionIds.includes('social')],
  showAmount: ['minimal', (state) => ['brief', 'mail', 'feed'].every((place) => densityOf(state, place) === 'calm')],
  briefAmount: ['calm', (state) => densityOf(state, 'brief') === 'calm'],
  mailAmount: ['more', (state) => densityOf(state, 'mail') === 'more'],
  feedAmount: ['calm', (state) => densityOf(state, 'feed') === 'calm'],
  sidePanel: ['on', (state) => state.panel.opensByItself === true],
  sidePanelShows: ['Now playing, Deliveries, Pinned, -Related', (state) => ['playing', 'deliveries', 'pinned'].every((id) => state.panel.order.includes(id)) && !state.panel.order.includes('related')],
  sidePanelFirst: ['World clocks, Quick note', (state) => state.panel.order.slice(0, 2).join() === 'clocks,note'],
  seasonalTouches: ['off', (state) => brief(state).seasonal === false],
  greeting: ['plain', (state) => brief(state).greeting === 'plain'],
  weatherDegrees: ['fahrenheit', (state) => brief(state).unit === 'f'],
  weatherColour: ['off', (state) => brief(state).weatherColour === false],
  clocks: ['London, Tokyo', (state) => brief(state).clocks.map(({ zone }) => zone).join() === 'Europe/London,Asia/Tokyo' && (brief(state).panel?.order || []).includes('clocks')],
  countdowns: ['Long walk 2030-07-10', (state) => brief(state).countdowns[0]?.name === 'Long walk' && brief(state).countdowns[0].day === '2030-07-10'],
  tree: ['cherry', (state) => brief(state).tree === 'cherry'],
  feedGrouping: ['list', (state) => brief(state).feedGrouping === 'list'],
  focusMinutes: ['45', (state) => state.focus.minutes === 45],
  feedOnPhone: ['flow', (state) => state.flow.phoneLook === 'flow'],
  feedOnDesktop: ['cards', (state) => state.flow.desktopLook === 'cards'],
  playbackSpeed: ['1.5', (state) => state.podcast.speed === 1.5],
  trending: ['off', (state) => state.feed.showsTrending === false],
  wholeArticles: ['off', (state) => state.getsArticles === false],
  summaryOpen: ['on', (state) => state.summaryOpen === true],
  askBarOpen: ['on', (state) => state.askBarOpen === true],
  moreAbout: ['bridges, sailing', (state) => state.interests.join() === 'bridges,sailing'],
  lessAbout: ['golf', (state) => state.less.join() === 'golf'],
  shortcuts: ['next: u', (state) => state.shortcuts?.next === 'u'],
};

test('each setting changes the open page at once, stands in “Recently changed” with the agent, and one click takes it back', async (t) => {
  assert.deepEqual(Object.keys(CASES), SETTINGS.filter(({ group }) => group === 'now').map(({ id }) => id), 'a new setting needs a case here');
  let own;
  let agent;
  for (const [n, [id, [value, isOnPage]]] of Object.entries(CASES).entries()) {
    // Ten changes an hour is the limit.
    if (n % 10 === 0) own = await openSettings(t);
    if (n % 10 === 0) agent = await own.addAgent('Codex');
    if (id === 'sidePanelShows') {
      await own.page.ask('/api/brief/choices', { panel: { order: ['related', 'weather'], folded: ['weather'] } });
    }
    assert.equal(isOnPage(await own.sync()), false, `${id} is another at first`);
    const before = (await agent.list())[id].value;
    const priorOrder = [...own.page.state().panel.order];
    const answer = await agent.set({ [id]: value });
    assert.equal(answer.status, 200, `${id}: ${answer.message}`);
    assert.deepEqual([answer.changed.map(({ setting }) => setting), answer.suggested, answer.already], [[id], [], []]);
    assert.equal(isOnPage(await own.sync()), true, `${id} shows on the open page`);
    if (id === 'sidePanelShows') {
      assert.deepEqual(own.page.state().panel.order, ['weather', 'playing', 'deliveries', 'pinned']);
      assert.deepEqual(own.page.state().panel.folded, ['weather']);
    }
    const rows = (await own.changes()).filter(({ undone }) => !undone);
    assert.deepEqual(rows.map(({ by, agent: name }) => [by, name]), [['agent', 'Codex']], `${id} is one row`);
    assert.notEqual((await agent.list())[id].value, before);
    if (id.startsWith('sidePanel') && id !== 'sidePanel') {
      const reopened = await own.openPage();
      await reopened.store.syncServer();
      assert.deepEqual(reopened.state().panel.order, own.page.state().panel.order, id);
    }

    await own.page.ask('/api/keep/changes/undo', { n: rows[0].n });
    if (id === 'sidePanelShows') {
      await own.page.ask('/api/brief/choices', { panel: { order: ['related', 'weather'], folded: ['weather'] } });
    }
    assert.equal(isOnPage(await own.sync()), false, `${id} is as it was`);
    assert.equal((await agent.list())[id].value, before);
    assert.deepEqual(own.page.state().panel.order, priorOrder, id);
    assert.equal((await own.changes()).filter(({ undone }) => !undone).length, 0);
  }
});

test('several at once are one change, and Undo on the page takes back the layout and the Brief together', async (t) => {
  const { page, sync, addAgent } = await openSettings(t);
  const agent = await addAgent();
  const { changed } = await agent.set({ appearance: 'dark', textSize: 'large', greeting: 'plain', clocks: 'Tokyo' });
  assert.deepEqual(changed, [
    { setting: 'appearance', value: 'dark', from: 'computer' },
    { setting: 'textSize', value: 'large', from: 'normal' },
    { setting: 'greeting', value: 'plain', from: 'warm' },
    { setting: 'clocks', value: 'Tokyo', from: 'None' },
  ]);
  let state = await sync();
  assert.match(state.toast.message, /^Your agent: /);
  assert.equal(state.server.layout.versions.length, 1);
  assert.deepEqual([state.readerScale, brief(state).greeting], ['large', 'plain']);
  await page.store.undoCustomization();
  state = await sync();
  assert.deepEqual([state.theme, state.readerScale, brief(state).greeting, brief(state).clocks, brief(state).panel], ['computer', 'normal', 'warm', [], null]);
});

test('the person’s own choice after it stays when the agent’s change is undone', async (t) => {
  const { page, sync, addAgent, choices } = await openSettings(t);
  const agent = await addAgent();
  await agent.set({ playbackSpeed: '1.5', textSize: 'large', greeting: 'plain' });
  await sync();
  await page.ask('/api/layout/change', { playSpeed: 2 });
  await page.ask('/api/brief/choices', { greeting: 'off' });
  await sync();
  await page.store.undoCustomization();
  const state = await sync();
  assert.deepEqual([state.podcast.speed, state.readerScale, (await choices()).greeting], [2, 'normal', 'off']);
});

test('lists get more or less, and never lose what was not named', async (t) => {
  const { addAgent, sync } = await openSettings(t);
  const agent = await addAgent();
  await agent.set({ clocks: 'London, Tokyo', countdowns: 'Long walk 2030-07-10, Race 2030-08-01', hiddenSections: 'social, video' });
  await agent.set({ clocks: '-london, Lima', countdowns: '-long walk', hiddenSections: '-social' });
  const state = await sync();
  assert.deepEqual(brief(state).clocks.map(({ name }) => name), ['Tokyo', 'Lima']);
  assert.deepEqual(brief(state).countdowns.map(({ name }) => name), ['Race']);
  assert.deepEqual(['social', 'video'].map((id) => state.visibleSectionIds.includes(id)), [true, false]);
});

test('one wrong among good ones changes nothing, and the answer says what exists', async (t) => {
  const { addAgent, sync, changes } = await openSettings(t);
  const agent = await addAgent();
  const initialSeq = (await sync()).server.layout.seq;
  const wrong = await agent.set({ appearance: 'dark', letters: 'comic', colour: 'blue' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.message, /letters: Use one of: standard, sans, serif\./);
  assert.match(wrong.message, /There is no setting “colour”\. There are: appearance, .*weekStart/);
  assert.match(wrong.message, /Nothing was changed\.$/);
  const bad = { focusMinutes: '7', clocks: 'Atlantis', countdowns: 'Walk 2030-02-31', weatherPlace: 'x', textSize: '', hiddenSections: 'settings', playbackSpeed: '9', keepItems: '4', birthday: '13-45', aiDailyItems: '501', firstName: 'a@b.example' };
  for (const [id, value] of Object.entries(bad)) assert.equal((await agent.set({ greeting: 'off', [id]: value })).status, 400, id);
  for (const body of [{}, { changes: [] }, { changes: [{ setting: 'appearance' }] }, { changes: [{ setting: 'appearance', value: { a: 1 } }] }, { changes: [{ setting: 'appearance', value: 'dark', by: 'person' }] }, { changes: Array(11).fill({ setting: 'appearance', value: 'dark' }) }]) {
    assert.equal((await agent.ask('/api/layout/agent/settings', body)).status, 400);
  }
  const twice = await agent.ask('/api/layout/agent/settings', { changes: [{ setting: 'appearance', value: 'dark' }, { setting: 'Light or dark', value: 'light' }] });
  assert.match(twice.message, /Name each setting once/);
  const state = await sync();
  assert.deepEqual([state.theme, brief(state).greeting, state.server.layout.seq, (await changes()).length], ['computer', 'warm', initialSeq, 0]);
});

test('ten changes an hour, and looking, mistakes and what is like that already do not count', async (t) => {
  const { addAgent } = await openSettings(t);
  const agent = await addAgent();
  for (let n = 0; n < 10; n += 1) {
    assert.equal((await agent.set({ focusMinutes: n % 2 ? '25' : '45' })).status, 200);
    assert.deepEqual((await agent.set({ focusMinutes: n % 2 ? '25' : '45' })).already, ['focusMinutes']);
    await agent.set({ focusMinutes: 'wrong' });
  }
  const last = await agent.set({ focusMinutes: '45' });
  assert.equal(last.status, 409);
  assert.match(last.message, /10 times an hour/);
  // The same limit, whichever way it comes.
  assert.equal((await agent.ask('/api/layout/agent/page', { theme: 'mocha' })).status, 409);
});

test('a muted agent looks and changes nothing, a removed one is refused, and so are a waiting one and one without a name', async (t) => {
  const { page, addAgent, nameless, sync } = await openSettings(t);
  const [muted, removed, waiting] = [await addAgent('Codex'), await addAgent('Antigravity'), await addAgent('Claude Code', { isApproved: false })];
  await page.ask('/api/agents/mute', { id: muted.id, isMuted: true });
  await page.ask('/api/agents/remove', { id: removed.id });
  const initialSeq = (await sync()).server.layout.seq;
  assert.equal((await muted.list()).appearance.value, 'computer');
  const others = [['page', { theme: 'mocha' }], ['topics', { more: ['sailing'] }], ['undo', {}], ['sources', { remove: ['x'] }], ['suggest', { addresses: ['https://new.example/'] }], ['suggest-modules', { off: ['podcasts'] }]];
  assert.match((await muted.set({ appearance: 'dark' })).message, /The person muted this agent/);
  for (const [name, body] of others) assert.match((await muted.ask(`/api/layout/agent/${name}`, body)).message, /The person muted this agent/, name);
  assert.equal((await removed.ask('/api/layout/agent/settings')).status, 403);
  assert.equal((await removed.set({ appearance: 'dark' })).status, 403);
  assert.deepEqual([(await sync()).theme, page.state().server.layout.seq], ['computer', initialSeq]);

  for (const agent of [waiting, nameless]) {
    for (const [id, value] of [['greeting', 'plain'], ['briefAmount', 'calm'], ['keepItems', '14'], ['rule', 'Show me less about golf'], ['modules', '-podcasts']]) {
      const refused = await agent.set({ appearance: 'dark', [id]: value });
      assert.equal(refused.message, NOT_APPROVED, id);
    }
    assert.equal((await agent.set({ textSize: 'large' })).message, NOT_APPROVED);
    assert.equal((await agent.ask('/api/layout/agent/settings')).message, NOT_APPROVED);
  }
  assert.equal((await sync()).server.layout.seq, initialSeq);
});

test('what one browser had goes to the server once, and an agent’s change is not overwritten by another old browser', async (t) => {
  const app = await openSettings(t);
  // As the pages before this version wrote it.
  const storage = memoryStorage({ 'counterphase.web.view.v1': JSON.stringify({ speed: 1.25, focusMinutes: 45, density: { brief: 'calm' }, showsTrending: false }) });
  const old = await app.openPage({ storage });
  await old.settled();
  const taken = (await app.sync()).server.layout;
  assert.deepEqual([taken.playSpeed, taken.focusMinutes, taken.briefAmount, taken.showsTrending], [1.25, 45, 'calm', false], 'the other page has it too');
  assert.equal(app.page.state().podcast.speed, 1.25);
  await app.page.ask('/api/layout/carry', { playSpeed: 1.5, lineLength: 'wide' });
  await app.page.ask('/api/layout/carry', { playSpeed: 2, letters: 'serif' });
  const state = await app.sync();
  assert.deepEqual([state.podcast.speed, state.look.width, state.look.font], [1.25, 'wide', 'serif']);
  assert.deepEqual([state.server.layout.versions.length, (await app.changes()).length], [0, 0], 'it is no change');
  await assert.rejects(app.page.ask('/api/layout/carry', { theme: 'mocha' }));
  assert.equal((await old.store.syncServer(), old.state().podcast.speed), 1.25);
});

test('Undo for shortcuts puts back the whole previous key map, not only the last key', async (t) => {
  const { page, sync, addAgent, changes } = await openSettings(t);
  const agent = await addAgent();

  // Person starts with a custom multi-key map.
  const initialMap = { next: 'u', previous: 'i' };
  await page.ask('/api/layout/change', { shortcuts: initialMap });
  assert.deepEqual((await sync()).shortcuts, initialMap);

  // 1. Agent changes multiple keys in one call; page Undo restores the whole previous key map.
  assert.equal((await agent.set({ shortcuts: 'next: y, done: x' })).status, 200);
  assert.deepEqual((await sync()).shortcuts, { next: 'y', previous: 'i', done: 'x' });
  await page.store.undoCustomization();
  assert.deepEqual((await sync()).shortcuts, initialMap, 'page Undo restores whole previous key map');

  // 2. Agent resets all shortcuts; agent Undo restores the whole previous key map.
  assert.equal((await agent.set({ shortcuts: 'reset' })).status, 200);
  assert.deepEqual((await sync()).shortcuts, {});
  assert.equal((await agent.ask('/api/layout/agent/undo', {})).status, 200);
  assert.deepEqual((await sync()).shortcuts, initialMap, 'agent Undo after reset restores whole previous key map');

  // 3. Two consecutive agent shortcut changes merge into one Recently changed row; undoing it restores the whole original map.
  assert.equal((await agent.set({ shortcuts: 'next: y' })).status, 200);
  assert.equal((await agent.set({ shortcuts: 'done: x' })).status, 200);
  assert.deepEqual((await sync()).shortcuts, { next: 'y', previous: 'i', done: 'x' });
  const latest = (await changes()).find(({ undone, by }) => !undone && by === 'agent');
  assert.ok(latest, 'merged agent shortcuts row exists in Recently changed');
  await page.ask('/api/keep/changes/undo', { n: latest.n });
  assert.deepEqual((await sync()).shortcuts, initialMap, 'Recently changed Undo restores whole map from before the first change');
});
