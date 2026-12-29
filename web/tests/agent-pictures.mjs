/** Pictures of the bar, light and dark, at the same width, with the stand-in agent: `node tests/agent-pictures.mjs`. */
import fs from 'node:fs/promises';

import { openPage } from './agent-page-helpers.mjs';

const OUT = '/private/tmp/claude-501/p1';
await fs.mkdir(OUT, { recursive: true });
const letters = [
  { from: 'Noor Haddad <noor@haddad.example>', subject: 'Saturday', ago: 1, text: 'See you Saturday.' }, { from: 'Noor Lind <noor@lind.example>', subject: 'Tiles', ago: 2, text: 'The tiles came.' },
  { from: 'Tomas Wrenfield <tomas@wrenfield.example>', subject: 'Kitchen plans, version 3', ago: 3, text: 'Hello,\n\nHere is version 3. I need a yes before we meet.\n\nTomas' },
];
for (const isDark of [false, true]) {
  const after = [];
  const look = isDark ? 'dark' : 'light';
  const { open, addAgent } = await openPage({ after: (fn) => after.push(fn) }, { letters, async script({ text, use }) {
    if (/^tell/.test(text)) return use('write_mail', { text: 'Hello Tomas,\n\nYes, Thursday works.\n\nBest, Ada' }).then(() => '');
    if (/^write/.test(text)) return use('write_mail', { text: 'Hello Tomas,\n\nShall we meet on Friday at 10:00?', subject: 'Meeting on Friday', to: ['Tomas'], cc: ['Noor'], new: true }).then(() => '');
    return '';
  } });
  try {
    const page = await open('/mail', 'Kitchen plans', { isDark });
    await page.press('a', { alt: true });
    await page.until(() => document.activeElement?.id === 'agent-input');
    await page.type('tell them Thursday works');
    await page.picture(`${OUT}/bar-typing-${look}.png`);
    await page.press('Enter');
    await page.done();
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await page.picture(`${OUT}/bar-done-${look}.png`);
    await page.click('.agent-box [data-do="close"]');

    await page.tell('write to Tomas to meet Friday at ten, with Noor in copy');
    await page.until(() => document.querySelector('.agent-card')?.textContent.includes('Who do you mean for Cc?'));
    await new Promise((resolve) => setTimeout(resolve, 1300));
    await page.picture(`${OUT}/new-mail-choice-${look}.png`);

    const agent = await addAgent();
    await agent.ask('page/use', { steps: [{ do: 'go', place: 'feed' }] });
    await page.until(() => document.querySelector('[data-do="halt"]'));
    await page.picture(`${OUT}/outside-${look}.png`);

    await page.run(() => { history.pushState(null, '', '/settings'); dispatchEvent(new PopStateEvent('popstate')); });
    await page.until(() => [...document.querySelectorAll('button, a')].find((one) => one.textContent.trim() === 'Privacy')?.click() ?? true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await page.until(() => [...document.querySelectorAll('label, span, b')].find((one) => one.textContent.trim() === 'Can use the page')?.scrollIntoView({ block: 'center' }) ?? true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.picture(`${OUT}/settings-switch-${look}.png`);
  } finally {
    for (const fn of after.reverse()) await fn();
  }
}
process.stdout.write(`Pictures in ${OUT}\n`);
