/**
 * P2 A proof: 160+ invented spoken sentences (over a third untouched), seam cuts, timing per part,
 * fast AI polish guard, and server route checks. Invented names and data only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { acceptPolish, tidyParts, tidySpeech } from '../server/modules/speech/tidy.mjs';
import { createHearing, SAMPLE_RATE } from '../server/modules/speech/hearing.mjs';
import { createSpeechModule } from '../server/modules/speech/index.mjs';
import { openReaders } from './server-readers-helpers.mjs';

/** Over a third of the corpus: sentences that MUST stay byte-for-byte identical. */
const KEEP_EXACT = [
  // Names, numbers, dates, times, addresses, URLs, emails, quotes
  'Thank you, Nora.',
  'Send the invoice to sam.patel@example.org before 14:30.',
  'Check https://status.example.org/v2/builds?id=42 for details.',
  'The flight leaves at 07:45 from Terminal 3, Gate B12.',
  'Order number 984-221 costs 129.50 euros.',
  'Please invite Priya, Theo, Maya and Omar to the Thursday review.',
  'He said, "Um, I think we should wait" and then smiled.',
  'The note reads: “uh, check the valve first”.',
  'Press the like button if you want to bookmark it.',
  'I mean it when I say the deadline cannot move.',
  'She had had enough of the delays by Friday.',
  'I know that that setting is stored on disk.',
  'No, no, we should keep the earlier draft.',
  'Yes, yes, that makes complete sense.',
  'It was a very, very long afternoon.',
  'We are really, really close to finishing.',
  'They spent two weeks in Bora Bora last autumn.',
  'The parcel was routed through Walla Walla.',
  'Uh-huh, I heard you clearly.',
  'Mm-hmm, go ahead and send it.',
  'Would you like tea or coffee?',
  'I like the new layout much better.',
  'It looks like rain this afternoon.',
  'That sounds like a sensible plan.',
  'Something like twenty people signed up.',
  'Nothing like a quiet morning to get work done.',
  'Do you know when the train arrives?',
  'Did you know that the library closes at six?',
  'As you know, the archive is read-only.',
  'Let me know if you know the postcode.',
  'Tell me what I mean to change in section four.',
  'I mean to finish the report tonight.',
  'She means business this quarter.',
  'Wait, wait, let me check the calendar first.',
  'So, so far the tests are green.',
  'Well, well, look who finally arrived.',
  'Knock, knock, is anyone in the studio?',
  'Use `um_count` as the variable name.',
  'Ah, I see what you mean now.',
  // Dutch sentences containing "er" ("there") — MUST NOT remove "er"
  'Er is nog genoeg tijd voor de vergadering.',
  'Ik denk dat er morgen veel regen valt.',
  'We hebben er samen lang over nagedacht.',
  'Hij was er gisteren helaas niet bij.',
  'Zijn er nog vragen over het voorstel?',
  'Ik ga er vanmiddag even naar kijken.',
  'Er staan drie bestanden in de map.',
  'Het ziet er goed uit voor vrijdag.',
  'Daar kan ik er nog twee van gebruiken.',
  // German sentences containing "er" ("he") — MUST NOT remove "er"
  'Er kommt morgen um zehn Uhr ins Büro.',
  'Ich glaube, er hat den Bericht schon geschickt.',
  'Wenn er anruft, sag ihm bitte Bescheid.',
  'Das ist der Plan, den er vorgeschlagen hat.',
  'Er und seine Schwester fahren nach Hamburg.',
  'Gestern sagte er, dass alles bereit ist.',
  'Ob er heute noch Zeit hat, weiß ich nicht.',
  'Er arbeitet seit drei Jahren an dem Projekt.',
  // French / Spanish / Italian normal sentences
  'Il est déjà parti pour la gare.',
  'C’est une bonne idée pour jeudi matin.',
  'No hay problema, lo revisamos mañana.',
  'Questo è il documento finale per Elena.',
];

/** Sentences with fillers, repetitions, false starts, mid-sentence capitals and comma artefacts. */
const TIDY_CASES = [
  // Marc's exact example
  [
    'Thank you, Nora. Um we just wanted to be reassured that everything It\'s uh on track, uh thank you.',
    'Thank you, Nora. We just wanted to be reassured that everything\'s on track. Thank you.',
  ],
  // Leading hesitation sounds
  ['Um, we should leave at nine.', 'We should leave at nine.'],
  ['Uh, can you send the slides?', 'Can you send the slides?'],
  ['Er, I think the door is locked.', 'I think the door is locked.'],
  ['Erm, let us check the notes first.', 'Let us check the notes first.'],
  ['Hmm, that does not look right.', 'That does not look right.'],
  ['Um we need two more chairs.', 'We need two more chairs.'],
  ['Uh... I will call Theo back.', 'I will call Theo back.'],
  ['Um, uh, we can meet on Tuesday.', 'We can meet on Tuesday.'],
  ['Done. Um we can move on now.', 'Done. We can move on now.'],
  ['Great! Uh let me share the link.', 'Great! Let me share the link.'],
  ['Is it ready? Erm yes, mostly.', 'Is it ready? Yes, mostly.'],
  // Mid-sentence hesitation sounds
  ['We need to um finish the summary today.', 'We need to finish the summary today.'],
  ['I was uh checking the schedule earlier.', 'I was checking the schedule earlier.'],
  ['The train is erm delayed by ten minutes.', 'The train is delayed by ten minutes.'],
  ['She wants to hmm revisit the budget.', 'She wants to revisit the budget.'],
  ['Can you er pass me the blue folder?', 'Can you pass me the blue folder?'],
  ['We should, um, confirm with Priya.', 'We should confirm with Priya.'],
  ['The meeting is, uh, moved to room 4B.', 'The meeting is moved to room 4B.'],
  ['Everything is, ah, on track now.', 'Everything is on track now.'],
  ['I think, erm, that Tuesday works best.', 'I think that Tuesday works best.'],
  ['We can, hmm, try the shorter route.', 'We can try the shorter route.'],
  ['Yes, um, that works for me.', 'Yes, that works for me.'],
  ['Well, uh, we could ask Liam.', 'Well, we could ask Liam.'],
  ['Sorry, um, I missed your earlier note.', 'Sorry, I missed your earlier note.'],
  ['Okay, uh, let us start at ten.', 'Okay, let us start at ten.'],
  ['Hi, um, are you free at three?', 'Hi, are you free at three?'],
  ['Thanks, uh, I got the file.', 'Thanks, I got the file.'],
  ['Please, um, keep this confidential.', 'Please, keep this confidential.'],
  ['Actually, uh, the file is already there.', 'Actually, the file is already there.'],
  ['However, um, we still need approval.', 'However, we still need approval.'],
  ['It is um, ready for review.', 'It is ready for review.'],
  ['We were uh, planning to leave early.', 'We were planning to leave early.'],
  ['They arrived, uh late yesterday.', 'They arrived late yesterday.'],
  ['The package is, um on the desk.', 'The package is on the desk.'],
  ['That should be enough, um.', 'That should be enough.'],
  ['Let me check that uh.', 'Let me check that.'],
  ['Everything is ready, um, thanks.', 'Everything is ready. Thanks.'],
  ['We are all set, uh thank you.', 'We are all set. Thank you.'],
  ['I sent the file, um, to Nora at 15:00.', 'I sent the file to Nora at 15:00.'],
  ['The quote is uh 450 pounds, um, excluding delivery.', 'The quote is 450 pounds excluding delivery.'],
  // Multiple fillers in one utterance
  ['Um, I think, uh, we should, erm, call Maya tomorrow.', 'I think we should call Maya tomorrow.'],
  ['Uh, Nora said, um, the build is, uh, green.', 'Nora said the build is green.'],
  ['Erm, we have, um, three items left on the list.', 'We have three items left on the list.'],
  ['Um... so we will, uh, meet at 11:00, uh, near the station.', 'So we will meet at 11:00 near the station.'],
  ['Hmm, I guess, um, we can ship it on Monday.', 'I guess we can ship it on Monday.'],
  // Discourse fillers ("like", "you know", "I mean") only where clearly filler
  ['You know, we should probably book the tickets now.', 'We should probably book the tickets now.'],
  ['I think, you know, the simpler design is better.', 'I think the simpler design is better.'],
  ['It takes about ten minutes, you know.', 'It takes about ten minutes.'],
  ['I mean, we can always change it later.', 'We can always change it later.'],
  ['It is, I mean, completely fine by me.', 'It is completely fine by me.'],
  ['Done. I mean, we still need to test it.', 'Done. We still need to test it.'],
  ['Like, we have to finish this before noon.', 'We have to finish this before noon.'],
  ['It was, like, twenty degrees outside.', 'It was twenty degrees outside.'],
  ['We should, like, check the logs first.', 'We should check the logs first.'],
  // Discourse fillers alongside real uses that MUST stay
  ['You know, I like the new icon.', 'I like the new icon.'],
  ['I mean, I mean it sincerely.', 'I mean it sincerely.'],
  ['Like, press the like button twice.', 'Press the like button twice.'],
  ['Um, do you know where the keys are?', 'Do you know where the keys are?'],
  ['Uh, as you know, Nora leads the team.', 'As you know, Nora leads the team.'],
  // Repeated words (stutters)
  ['We need to to send the draft.', 'We need to send the draft.'],
  ['The the server restarted cleanly.', 'The server restarted cleanly.'],
  ['I I think that makes sense.', 'I think that makes sense.'],
  ['Can we we check the second page?', 'Can we check the second page?'],
  ['It is is ready for testing.', 'It is ready for testing.'],
  ['Please check the, the attachment.', 'Please check the attachment.'],
  ['We should, to, to be fair, wait a day.', 'We should, to be fair, wait a day.'],
  ['I, I will bring the charger.', 'I will bring the charger.'],
  ['And and then we close the ticket.', 'And then we close the ticket.'],
  ['We support, we support local backups.', 'We support local backups.'],
  ['I need to, I need to call Omar.', 'I need to call Omar.'],
  ['We will, we will check tomorrow.', 'We will check tomorrow.'],
  ['It was the the third option.', 'It was the third option.'],
  // Broken-off starts and self-repairs
  ['notific Notifications need to be synced.', 'Notifications need to be synced.'],
  ['Sched— schedule the call for Thursday.', 'Schedule the call for Thursday.'],
  ['We wan... wanted to confirm the time.', 'We wanted to confirm the time.'],
  ['Check the attach- attachment before sending.', 'Check the attachment before sending.'],
  ['Everything It\'s working smoothly now.', 'Everything\'s working smoothly now.'],
  ['I think something It\'s missing from page two.', 'I think something\'s missing from page two.'],
  ['We checked that everything It\'s in order.', 'We checked that everything\'s in order.'],
  // Mid-sentence false capitals from recogniser joins
  ['We wanted to check That the file arrived.', 'We wanted to check that the file arrived.'],
  ['Please tell Priya Because she asked earlier.', 'Please tell Priya because she asked earlier.'],
  ['Let me know If you need anything else.', 'Let me know if you need anything else.'],
  ['I will look at it When I get back.', 'I will look at it when I get back.'],
  ['They finished early And went home.', 'They finished early and went home.'],
  ['It looks good But we should test once more.', 'It looks good but we should test once more.'],
  ['We are ready So let us begin.', 'We are ready so let us begin.'],
  ['Keep the copy Until the review is over.', 'Keep the copy until the review is over.'],
  // Other languages' sure hesitation sounds (while preserving "er" in Dutch/German!)
  ['Ähm, ich glaube, er kommt um zehn.', 'Ich glaube, er kommt um zehn.'],
  ['Ich denke, äh, wir sollten er und mich einladen.', 'Ich denke wir sollten er und mich einladen.'],
  ['Das ist, öhm, eine gute Frage.', 'Das ist eine gute Frage.'],
  ['Er hat, ähm, das Buch schon gelesen.', 'Er hat das Buch schon gelesen.'],
  ['Ehm, ik denk dat er genoeg plek is.', 'Ik denk dat er genoeg plek is.'],
  ['We gaan, um, morgen naar Utrecht.', 'We gaan morgen naar Utrecht.'],
  ['Er is, uh, nog koffie in de keuken.', 'Er is nog koffie in de keuken.'],
  ['Euh, nous pouvons partir à midi.', 'Nous pouvons partir à midi.'],
  ['Je pense, euh, que c’est parfait.', 'Je pense que c’est parfait.'],
  ['Heu, il faut vérifier le fichier.', 'Il faut vérifier le fichier.'],
  // Combined realistic dictations
  ['Um, hi Sam, I I just wanted to, uh, check if the the report is ready.', 'Hi Sam, I just wanted to check if the report is ready.'],
  ['Uh, we had had a look at it, um, and everything It\'s fine.', 'We had had a look at it and everything\'s fine.'],
  ['You know, Nora, um, send it to nora@example.org before 17:00, uh thank you.', 'Nora, send it to nora@example.org before 17:00. Thank you.'],
  ['Um, he said "uh, leave it" and then, uh, closed the laptop.', 'He said "uh, leave it" and then closed the laptop.'],
  ['Erm, no, no, I mean, we should keep the 3.5 version.', 'No, no, we should keep the 3.5 version.'],
  ['Uh, the link https://example.org/um/uh works, um, on mobile too.', 'The link https://example.org/um/uh works on mobile too.'],
  ['Um, we need to to update, like, three files before Friday.', 'We need to update three files before Friday.'],
  ['I think, uh, That everything It\'s ready for Theo.', 'I think that everything\'s ready for Theo.'],
];

test('160+ invented spoken sentences: zero wrongly removed words, low missed fillers, fast per part', () => {
  const total = KEEP_EXACT.length + TIDY_CASES.length;
  assert.ok(total >= 150, `Expected >= 150 sentences, got ${total}`);
  assert.ok(KEEP_EXACT.length >= Math.ceil(total / 3), `Expected >= 1/3 untouched, got ${KEEP_EXACT.length}/${total}`);

  let wronglyRemoved = 0;
  let missedFillers = 0;
  const failures = [];

  const t0 = performance.now();
  for (const sentence of KEEP_EXACT) {
    const got = tidySpeech(sentence);
    if (got !== sentence) {
      wronglyRemoved += 1;
      failures.push(`KEEP: ${JSON.stringify(sentence)} -> ${JSON.stringify(got)}`);
    }
  }
  for (const [input, expected] of TIDY_CASES) {
    const got = tidySpeech(input);
    if (got !== expected) {
      if (/\b(um+|uh+|erm+|hmm+|ähm?|euh)\b/i.test(got) && !/\b(um+|uh+|erm+|hmm+|ähm?|euh)\b/i.test(expected)) {
        missedFillers += 1;
      } else {
        wronglyRemoved += 1;
      }
      failures.push(`TIDY: ${JSON.stringify(input)}\n  want: ${JSON.stringify(expected)}\n  got:  ${JSON.stringify(got)}`);
    }
  }
  const elapsedMs = performance.now() - t0;
  const msPerPart = elapsedMs / total;

  assert.equal(failures.length, 0, `${failures.length} mismatches (wronglyRemoved=${wronglyRemoved}, missedFillers=${missedFillers}):\n${failures.slice(0, 15).join('\n')}`);
  assert.equal(wronglyRemoved, 0);
  assert.equal(missedFillers, 0);
  assert.ok(msPerPart < 5, `Expected < 5 ms/part, got ${msPerPart.toFixed(3)} ms`);
});

test('parts cut at bad places are tidied together at their seam', () => {
  const cases = [
    [['We wanted to check that', 'The file arrived on time.'], 'We wanted to check that the file arrived on time.'],
    [['We finished the draft and.', 'The review starts at ten.'], 'We finished the draft and the review starts at ten.'],
    [['Please send it to.', 'Nora before noon.'], 'Please send it to Nora before noon.'],
    [['We checked the', 'the second table.'], 'We checked the second table.'],
    [['Thank you, Nora. Um we wanted to check that everything', 'It\'s uh on track, uh thank you.'], 'Thank you, Nora. We wanted to check that everything\'s on track. Thank you.'],
    [['She had', 'had enough already.'], 'She had had enough already.'],
    [['We will meet', 'Nora at the station.'], 'We will meet Nora at the station.'],
    [['We looked at the logs', ', and everything passed.'], 'We looked at the logs, and everything passed.'],
    [['Ik denk dat er', 'Nog tijd is.'], 'Ik denk dat er nog tijd is.'],
    [['Ich glaube, er', 'Hat es schon fertig.'], 'Ich glaube, er hat es schon fertig.'],
  ];
  for (const [parts, expected] of cases) {
    assert.equal(tidyParts(parts), expected, JSON.stringify(parts));
  }
  // With tidy: false, parts stay verbatim (just joined with a space).
  assert.equal(tidyParts(['Um, we checked', 'The file.'], { tidy: false }), 'Um, we checked The file.');
});

test('hearing respects tidy on/off and returns raw alongside tidied text', async () => {
  const engine = {
    warm() {},
    isBusy: () => false,
    words: async () => 'Um, we wanted to check The file, uh, today.',
  };
  const hearing = createHearing({ engine });
  const tone = Int16Array.from({ length: SAMPLE_RATE }, (_, i) => 3000 * Math.sin(i / 9));
  const sound = Buffer.from(tone.buffer).toString('base64');

  const { id } = hearing.start({ tidy: true });
  await hearing.add({ id, n: 0, sound });
  const finished = await hearing.finish({ id });
  assert.equal(finished.text, 'We wanted to check the file today.');
  assert.equal(finished.raw, 'Um, we wanted to check The file, uh, today.');

  const { id: rawId } = hearing.start({ tidy: false });
  await hearing.add({ id: rawId, n: 0, sound });
  const rawDone = await hearing.finish({ id: rawId });
  assert.equal(rawDone.text, 'Um, we wanted to check The file, uh, today.');
  assert.equal(rawDone.raw, 'Um, we wanted to check The file, uh, today.');
});

test('acceptPolish allows grammar/restart repairs and drops unsafe or over-eager AI edits', () => {
  // Valid repairs
  assert.equal(
    acceptPolish('We was going to check with Nora at 14:00.', 'We were going to check with Nora at 14:00.'),
    'We were going to check with Nora at 14:00.',
  );
  assert.equal(
    acceptPolish('I wanted to ask if we can move it to Thursday.', 'I wanted to ask if we could move it to Thursday.'),
    'I wanted to ask if we could move it to Thursday.',
  );
  // Dropped: unchanged, empty, meta-reply, quotes, fences
  assert.equal(acceptPolish('Hello Nora.', 'Hello Nora.'), null);
  assert.equal(acceptPolish('Hello Nora.', ''), null);
  assert.equal(acceptPolish('Can you check this?', 'Here is the cleaned text: Can you check this?'), null);
  assert.equal(acceptPolish('Can you check this?', 'Sure, I can check that for you!'), null);
  assert.equal(acceptPolish('Hello Nora.', '"Hello Nora."'), null);
  assert.equal(acceptPolish('Hello Nora.', '```Hello Nora.```'), null);
  // Dropped: changed or dropped numbers
  assert.equal(acceptPolish('Meet at 14:30 in room 4.', 'Meet at 15:30 in room 4.'), null);
  assert.equal(acceptPolish('Order 984 costs 50 euros.', 'Order 984 costs euros.'), null);
  // Dropped: changed or dropped proper names / emails / URLs
  assert.equal(acceptPolish('Ask Nora about the draft.', 'Ask Clara about the draft.'), null);
  assert.equal(acceptPolish('Mail sam@example.org today.', 'Mail someone else today.'), null);
  assert.equal(acceptPolish('Open https://example.org/a now.', 'Open the link now.'), null);
  // Dropped: added too much / answered the prompt / dropped too much
  assert.equal(acceptPolish('What time is it?', 'What time is it? It is currently three in the afternoon and sunny outside.'), null);
  assert.equal(acceptPolish('One two three four five six seven eight nine ten.', 'One two.'), null);
});

test('/api/speech/polish runs only for fast local/API AI, skips CLI, respects allowAi and timeout', async (t) => {
  let calls = 0;
  let delayMs = 0;
  let reply = 'We were going to check with Nora.';
  const fakeAi = {
    id: 'ai',
    start: () => ({
      askAs: async (_job, req) => {
        calls += 1;
        if (delayMs) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, delayMs);
            req.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
          });
        }
        return { text: reply, by: 'test' };
      },
    }),
  };
  const speech = createSpeechModule({ polishTimeoutMs: 80 });
  const app = await openReaders(t, { modules: [fakeAi, speech] });

  const configPath = path.join(app.dataDir, 'config.json');
  const setAi = async (ai) => {
    const current = JSON.parse(await fs.readFile(configPath, 'utf8'));
    await fs.writeFile(configPath, JSON.stringify({ ...current, ai }, null, 2));
  };

  // Agent is forbidden (403).
  assert.equal((await app.agent('/api/speech/polish', { text: 'Hi', allowAi: true })).status, 403);

  // Default config has no local/api AI (or CLI): skipped without calling AI.
  const skipped = (await app.person('/api/speech/polish', { text: 'We was going to check with Nora.', allowAi: true })).body;
  assert.equal(skipped.changed, false);
  assert.equal(calls, 0);

  // Configure CLI provider -> still skipped (CLIs take seconds to start).
  await setAi({ type: 'cli', cli: 'claude', model: 'default' });
  const cliRes = (await app.person('/api/speech/polish', { text: 'We was going to check with Nora.', allowAi: true })).body;
  assert.equal(cliRes.changed, false);
  assert.equal(calls, 0);

  // Configure local model -> runs and returns accepted polish.
  await setAi({ type: 'local', server: 'ollama', model: 'llama3' });
  const localRes = (await app.person('/api/speech/polish', { text: 'We was going to check with Nora.', allowAi: true })).body;
  assert.equal(localRes.changed, true);
  assert.equal(localRes.text, 'We were going to check with Nora.');
  assert.equal(calls, 1);

  // allowAi: false -> never calls AI.
  const denied = (await app.person('/api/speech/polish', { text: 'We was going to check with Nora.', allowAi: false })).body;
  assert.equal(denied.changed, false);
  assert.equal(calls, 1);

  // Slow AI -> aborted cleanly at timeout, returns unchanged.
  delayMs = 300;
  const timedOut = (await app.person('/api/speech/polish', { text: 'We was going to check with Nora.', allowAi: true })).body;
  assert.equal(timedOut.changed, false);
  assert.equal(calls, 2);

  await app.close();
});
