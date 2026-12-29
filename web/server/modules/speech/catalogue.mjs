/**
 * What dictation needs, each file pinned by size and SHA-256. Chosen by trying four recognisers on 120 recordings in
 * English, Dutch and German: see docs/dictation.md.
 */
const MODEL = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0';
const VERSION = '2.0.4';

/** A change of model or program gets a folder of its own, so that an older version never reads half of it. */
export const FOLDER = `parakeet-v3-sherpa-${VERSION}`;

const model = (name, size, sha256) => ({ name, size, sha256, url: `${MODEL}/${name}` });
const MODEL_FILES = [
  model('encoder.int8.onnx', 653312901, '269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8'),
  model('decoder.int8.onnx', 11845274, '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'),
  model('joiner.int8.onnx', 6355277, 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'),
  model('tokens.txt', 93939, 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'),
];

const program = (name, size, sha256, holds) => ({ name: 'program.tgz', size, sha256, holds, url: `https://registry.npmjs.org/sherpa-onnx-${name}/-/sherpa-onnx-${name}-${VERSION}.tgz` });
const holdsLibraries = (extension) => ['sherpa-onnx.node', `libsherpa-onnx-c-api.${extension}`, `libonnxruntime.${extension}`];
/** By platform and processor. Only the first was tried. */
const PROGRAMS = {
  'darwin-arm64': program('darwin-arm64', 10822267, 'a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0', holdsLibraries('dylib')),
  'darwin-x64': program('darwin-x64', 12045255, '59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f', holdsLibraries('dylib')),
  'linux-x64': program('linux-x64', 11957555, '12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab', holdsLibraries('so')),
  'linux-arm64': program('linux-arm64', 14753238, 'ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19', holdsLibraries('so')),
  'win32-x64': program('win-x64', 9321134, 'c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee', ['sherpa-onnx.node', 'sherpa-onnx-c-api.dll', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll']),
};

/** @returns {{ program: { name: string, url: string, size: number, sha256: string, holds: string[] }, model: { name: string, url: string, size: number, sha256: string }[] } | null} */
export function partsFor(platform = process.platform, arch = process.arch) {
  const found = PROGRAMS[`${platform}-${arch}`];
  return found ? { program: found, model: MODEL_FILES } : null;
}
