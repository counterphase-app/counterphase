/** TEST ONLY. Invented records in the shapes the phone decodes (Swift Records.swift). */
export const readingItem = (id, title, extra = {}) => ({
  id, kind: 'article', shelf: 'forYou', title, source: 'Node test server', gist: 'Invented for the pairing test. No real content.',
  saved: 1_765_000_000_000, author: '', handle: '', why: 'Synthetic test record', hasText: false, ...extra,
});

export const readingSnapshot = (device, composed, items) => ({ composed, device, items });

export const briefSnapshot = (device, composed, greeting) => ({
  composed, device, greeting, mail: [], mailMore: 0, events: [], reminders: [], questions: [], held: 0, worthReading: 0, triage: [], name: 'Test', outThere: [],
});

export const ack = (intent, outcome, message, at) => ({ intent, outcome, message, at });
