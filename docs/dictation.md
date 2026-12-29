# Dictation

A person speaks, and the words appear in the text field they are in. The sound goes to the Counterphase server on their own computer, is recognised there, and is only ever in memory.

## How it works

1. The page (`web/src/shared/dictation/`) opens the microphone and sends pieces of at least 0.6 seconds to `/api/speech/add`: 16 kHz, one channel, two bytes a number. It keeps the whole recording in memory until the words are back, so a dropped connection loses nothing.
2. The server (`web/server/modules/speech/`) collects the pieces in memory and gives them to a recogniser in a process of its own. On a Mac that process runs in a sandbox without network and without writing files. It ends after three minutes without speech.
3. Long speech is recognised in parts of 4 to 10 seconds, cut where the voice is quietest, with half a second of silence around each part.
4. Only the person's own page can use these routes, not an agent and not the AI. The limits are five minutes and two recordings at once. A recording that is not heard from for a minute is forgotten.

The recogniser and its model are fetched once, when the person asks: 682 MB, pinned by size and SHA-256 in `catalogue.mjs`, kept in `speech/` in the data folder. Backups and exports leave it out, because it can be fetched again.

## Which model, and why

Four recognisers were tried on 120 recordings on an Apple silicon Mac: 30 public ones (Google FLEURS, CC BY 4.0), 30 with names, dates and rules made with the voices of macOS, and the same 60 again with four talkers and hiss behind the voice, 8 dB softer. Ten recordings for each language and kind.

Word errors in per cent, as public / own / public with noise / own with noise:

| | English | Dutch | German | All |
| --- | --- | --- | --- | --- |
| **Parakeet TDT 0.6B v3, int8 (as built)** | 4.6 / 5.9 / 5.7 / 6.9 | 8.6 / 9.5 / 13.3 / 20.0 | 3.7 / 7.5 / 9.4 / 31.1 | **9.8** |
| Whisper large-v3-turbo, q5 | 5.7 / 2.0 / 7.4 / 8.8 | 8.6 / 13.3 / 7.6 / 22.9 | 1.6 / 4.7 / 6.8 / 25.5 | **8.7** |
| Whisper small | 8.0 / 7.8 / 10.9 / 9.8 | 20.0 / 20.0 / 27.6 / 32.4 | 8.4 / 20.8 / 33.5 / 46.2 | 20.1 |
| Apple's own (macOS 27) | 7.4 / 9.8 / 12.6 / 16.7 | 23.3 / 16.2 / 51.0 / 44.8 | 1.6 / 17.9 / 17.3 / 31.1 | 20.8 |

| | Names right, of 88 | Time per recording, median (longest) | Memory | Runs on |
| --- | --- | --- | --- | --- |
| **Parakeet** | 51 | 96 ms (262) | about 1.9 GB | Processor only |
| Whisper turbo | 58 | 587 ms (1766) | 801 MB | Graphics processor; without it 7.7 s for each part |
| Whisper small | 43 | 190 ms (1337) | 829 MB | Graphics processor |
| Apple | 41 | 183 ms (819) | In a process of the system | macOS only |

Parakeet was chosen because it is fast enough to show words while someone speaks, needs no graphics processor, and has the same program for macOS, Linux and Windows. It writes capitals and full stops, and hears by itself which of 25 European languages is spoken. Whisper turbo makes slightly fewer mistakes and gets more names right. It could become a slower, more exact choice on Apple silicon.

Ten recordings a kind is a small set, and generated voices are clearer than people. Names are the weakest point of every model.

## Where it works

- **macOS on Apple silicon, Chrome:** tried with the real model.
- **macOS on Intel, Linux (x64 and arm64), Windows (x64):** the files are pinned, but nothing was tried there. The recogniser has no sandbox on Linux and Windows.
- **Safari and Firefox:** not tried. A browser that cannot turn the microphone into 16 kHz leaves that to the page.
- **Through an address without https:** browsers refuse the microphone there, and the page says so.
- A computer needs at least 4 GB of memory.

## Trying it without speaking

Tests use an invented recogniser and the beeping microphone of Chrome (`--use-fake-device-for-media-stream`). To play a file instead, add `--use-file-for-fake-audio-capture=<file.wav>%noloop` and `--disable-features=AudioServiceSandbox,AudioServiceOutOfProcess`; without the second, Chrome cannot read the file and the microphone is silent.
