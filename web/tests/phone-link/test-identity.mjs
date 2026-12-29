/** TEST ONLY. Fixed synthetic keys and names, public in this repository. The Swift vectors use the same bytes. */
const run = (first) => Buffer.from(Array.from({ length: 32 }, (_, i) => first + i));

export const TEST = {
  key1: Buffer.alloc(32, 0x11),
  key2: Buffer.alloc(32, 0x22),
  clientPrivate: run(0x01),
  serverPrivate: run(0x41),
  clientNonce: run(0x81),
  serverNonce: run(0xc1),
  host: '127.0.0.1',
  port: 47_999,
  deviceID: 'test-phone/é',
  macID: 'test-node-1',
  macName: 'Zoë’s test “server” / Büro 🧪',
  t0: 1_765_000_000_123,
};

export const testRing = () => ({ current: { version: 2, key: TEST.key2 }, previous: [{ version: 1, key: TEST.key1 }] });
