// A synthetic episode the browser can really play, offline: a quiet tone written as WAV and served over HTTPS
// as https://media.example/… (the address the parity fixture's podcast uses). Chrome reaches it through
// host-resolver rules and a throwaway self-signed certificate made with openssl, so nothing leaves the machine.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';

const RATE = 8000;

/** Unsigned 8-bit mono PCM: a soft 220 Hz tone, so the element has real sound to decode. */
export function toneWav(seconds) {
  const samples = RATE * seconds;
  const file = Buffer.alloc(44 + samples);
  file.write('RIFF', 0); file.writeUInt32LE(36 + samples, 4); file.write('WAVE', 8);
  file.write('fmt ', 12); file.writeUInt32LE(16, 16); file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22);
  file.writeUInt32LE(RATE, 24); file.writeUInt32LE(RATE, 28); file.writeUInt16LE(1, 32); file.writeUInt16LE(8, 34);
  file.write('data', 36); file.writeUInt32LE(samples, 40);
  for (let i = 0; i < samples; i += 1) file[44 + i] = 128 + Math.round(6 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  return file;
}

export function hasOpenssl() {
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

/**
 * @param {{ after: (fn: () => any) => void }} t
 * @param {{ seconds?: number, host?: string }} [options]
 * @returns {Promise<{ port: number, flags: string[] }>}
 */
export async function startAudioHost(t, { seconds = 960, host = 'media.example' } = {}) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'counterphase-audio-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const [key, cert] = ['key.pem', 'cert.pem'].map(name => path.join(folder, name));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${host}`,
    '-addext', `subjectAltName=DNS:${host}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const sound = toneWav(seconds);
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
    const start = range?.[1] ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), sound.length - 1) : sound.length - 1;
    response.writeHead(range ? 206 : 200, {
      'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      ...(range ? { 'content-range': `bytes ${start}-${end}/${sound.length}` } : {}),
    });
    response.end(request.method === 'HEAD' ? undefined : sound.subarray(start, end + 1));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    port,
    flags: [
      `--host-resolver-rules=MAP ${host}:443 127.0.0.1:${port}, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND`,
      `--proxy-bypass-list=127.0.0.1;localhost;${host}`,
      '--ignore-certificate-errors',
      '--autoplay-policy=no-user-gesture-required',
    ],
  };
}

/** Browser flags for an offline page that can play the synthetic episode; replaces the shared resolver and proxy rules. */
export const withAudio = (flags, audio) => [
  ...flags.filter(flag => !/^--(host-resolver-rules|proxy-bypass-list)=/.test(flag)), ...audio.flags,
];
