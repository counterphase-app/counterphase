/**
 * TEST ONLY. A phone server on 127.0.0.1 with public synthetic keys and invented records, for the Swift client test and
 * the iPhone Simulator. Prints one JSON event per line. It publishes a Brief and three reading items, and carries out
 * the phone's choices the way the Mac does: open, act, answer, remove, publish again.
 *
 *   node web/tests/phone-link/test-server.mjs [--port 0] [--label "first run"]
 */
import { parseArgs } from 'node:util';

import { encodePairingLink } from '../../server/phone/pairing.mjs';
import { createPhoneServer } from '../../server/phone/phone-server.mjs';
import { MemoryRecordStore } from '../../server/phone/record-store.mjs';
import { openRecord, sealRecord } from '../../server/phone/sealing.mjs';
import { TEST, testRing } from './test-identity.mjs';
import { ack, briefSnapshot, readingItem, readingSnapshot } from './test-records.mjs';

const { values } = parseArgs({ options: { port: { type: 'string', default: '0' }, label: { type: 'string', default: 'first run' } } });
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const ring = testRing();
const store = new MemoryRecordStore();
const { macID } = TEST;
const macName = 'Node test server';
let items = [1, 2, 3].map((n) => readingItem(`node-item-${n}`, `Synthetic item ${n} (${values.label})`, n === 1 ? {} : { shelf: 'readingList' }));

const put = (kind, recordID, record) => store.put(sealRecord({ kind, recordID, record, ring, now: Date.now() }));
const publish = () => {
  put('reading', 'current', readingSnapshot(macID, Date.now(), items));
  put('brief', 'current', briefSnapshot(macID, Date.now(), `Hello from Node, ${values.label}`));
};

/** An item with this id is left waiting, so a test can withdraw it. */
const HOLD = 'test-hold';
const REMOVING = new Set(['done', 'archive']);

function drain() {
  for (const env of store.list('intent')) {
    const intent = openRecord(env, 'intent', ring);
    if (intent.target.id === HOLD) continue;
    const known = REMOVING.has(intent.verb.kind) && intent.target.kind === 'reading' && items.some((i) => i.id === intent.target.id);
    say({ type: 'choice', verb: intent.verb.kind, target: intent.target, state: env.state, outcome: known ? 'applied' : 'unsupported' });
    if (known) items = items.filter((i) => i.id !== intent.target.id);
    put('ack', env.recordID, ack(intent.id, known ? 'applied' : 'unsupported', known ? 'Done' : 'The test server does not do that', Date.now()));
    store.delete('intent', env.recordID);
    if (known) publish();
  }
}

store.on('changed', (kinds) => {
  if (kinds.includes('intent')) setImmediate(drain);
  if (kinds.includes('device')) {
    for (const env of store.list('device')) say({ type: 'device', platform: openRecord(env, 'device', ring).platform });
  }
});
publish();

const server = createPhoneServer({ store, ring, macID, macName, rpc: { 'sync.refresh': () => ({}) }, onEvent: say });
const port = await server.listen({ port: Number(values.port) });
say({ type: 'ready', port, link: encodePairingLink({ host: TEST.host, port, macID, macName, ring }) });

const stop = () => server.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
