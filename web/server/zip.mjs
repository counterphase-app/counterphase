/** One ZIP file from a few texts, with what Node has. For the export from the page. */
import { crc32, deflateRawSync } from 'node:zlib';

const VERSION = 20;
/** Names are in UTF-8. */
const FLAGS = 0x0800;
const DEFLATE = 8;
/** Readable and writable by this user only, when it is unpacked on a Mac or Linux. */
const MADE_BY_UNIX = 0x0300 | VERSION;
const MODE = (0o100600 << 16) >>> 0;

/** The date as ZIP writes it: local time, in steps of two seconds. @param {Date} date */
const dosTime = (date) => [
  (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
  ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
];

/** @param {{ name: string, text: string }[]} files   Names with `/` @param {Date} [date] @returns {Buffer} */
export function zip(files, date = new Date()) {
  const [time, day] = dosTime(date);
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const { name, text, bytes } of files) {
    const path = Buffer.from(name, 'utf8');
    const content = bytes ? Buffer.from(bytes) : Buffer.from(text, 'utf8');
    const packed = deflateRawSync(content);
    /** The same in both places: version, flags, method, time, date, checksum, sizes, length of the name, no extra field. */
    const about = Buffer.alloc(26);
    about.writeUInt16LE(VERSION, 0);
    about.writeUInt16LE(FLAGS, 2);
    about.writeUInt16LE(DEFLATE, 4);
    about.writeUInt16LE(time, 6);
    about.writeUInt16LE(day, 8);
    about.writeUInt32LE(crc32(content), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(content.length, 18);
    about.writeUInt16LE(path.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), about, path, packed);
    const entry = Buffer.alloc(20);
    entry.writeUInt32LE(MODE, 8);
    entry.writeUInt32LE(offset, 12);
    directory.push(Buffer.from('PK\x01\x02', 'latin1'), uint16(MADE_BY_UNIX), about, entry.subarray(2, 16), path);
    offset += 30 + path.length + packed.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

function uint16(value) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}
