/**
 * Turns sound into words, in a process of its own: it needs about 2 GB, which only comes back when the process ends, and a
 * fault in it can't take Counterphase along. Gets samples from its parent and answers with text. Writes nothing.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const SAMPLE_RATE = 16_000;
const dir = process.argv[2];
const file = (name) => path.join(dir, name);
const speech = createRequire(import.meta.url)(file('sherpa-onnx.node'));

const recogniser = speech.createOfflineRecognizer({
  featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: file('encoder.int8.onnx'), decoder: file('decoder.int8.onnx'), joiner: file('joiner.int8.onnx') },
    tokens: file('tokens.txt'), modelType: 'nemo_transducer', provider: 'cpu', debug: 0,
    numThreads: Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2))),
  },
  decodingMethod: 'greedy_search',
});

process.on('message', (/** @type {{ id: number, sound: Int16Array }} */ { id, sound }) => {
  const samples = Float32Array.from(sound, (value) => value / 32768);
  const stream = speech.createOfflineStream(recogniser);
  speech.acceptWaveformOffline(stream, { samples, sampleRate: SAMPLE_RATE });
  speech.decodeOfflineStream(recogniser, stream);
  process.send({ id, text: JSON.parse(speech.getOfflineStreamResultAsJson(stream)).text });
});
process.on('disconnect', () => process.exit());
process.send({ ready: true });
