/**
 * A ZIP archive written as it is sent (milestone 20, criterion 6): nothing is held in memory but
 * the piece on its way, so a member's files can be larger than a Worker's memory. Every entry is
 * method 8 (deflate) with its size and checksum after its bytes, which every unpacker reads. A
 * file that is compressed already (a PDF, a recording, a picture) goes in deflate's own
 * "stored" blocks: the format is the same, and no time is spent on compressing it again.
 *
 * No ZIP64: an archive holds under 4 GB and 65,535 entries. `export.ts` stays well below: a part
 * is 500 files or 500 MB, and the largest single file the app keeps is a recording of 240 MB
 * (`MAX_AUDIO_BYTES` in `media.ts`). `zip` still checks.
 */
import { crc32 } from "node:zlib";

export interface ZipEntry {
  /** The path in the archive, with `/` between folders. */
  name: string;
  /** Its date, in milliseconds. */
  at: number;
  body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /** Whether the bytes are compressed already. */
  packed?: boolean;
}

const LIMIT = 0xffff_ffff;
/** The size and checksum follow the bytes (bit 3), and the name is UTF-8 (bit 11). */
const FLAGS = 0x0808;
const DEFLATE = 8;
const VERSION = 20;

/** Little-endian numbers: `[value, bytes]`. */
function record(fields: [value: number, bytes: 2 | 4][], ...tail: Uint8Array[]): Uint8Array {
  const head = fields.reduce((sum, [, bytes]) => sum + bytes, 0);
  const out = new Uint8Array(head + tail.reduce((sum, part) => sum + part.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [value, bytes] of fields) {
    if (bytes === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value >>> 0, true);
    at += bytes;
  }
  for (const part of tail) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A moment as MS-DOS kept it, in UTC: two-second steps from 1980. */
function dosTime(at: number): { time: number; date: number } {
  const d = new Date(Math.max(at, Date.UTC(1980, 0, 1)));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

type Bytes = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;

async function* compressed(body: Bytes): AsyncGenerator<Uint8Array> {
  const deflate = new CompressionStream("deflate-raw");
  const writer = deflate.writable.getWriter();
  const written = (async () => {
    try {
      for await (const chunk of body) await writer.write(chunk);
      await writer.close();
    } catch (error) {
      // The reader below then fails with the same error.
      await writer.abort(error).catch(() => {});
    }
  })();
  const reader = (deflate.readable as ReadableStream<Uint8Array>).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield value;
    }
  } finally {
    // A download that was given up stops here: the write that waits for room then fails, which
    // ends the loop above and closes what it reads from.
    await reader.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    await written;
  }
}

/** Deflate without compression: blocks of up to 65,535 bytes, each after a header of five. */
async function* stored(body: Bytes): AsyncGenerator<Uint8Array> {
  const header = (length: number, last: boolean) =>
    new Uint8Array([
      last ? 1 : 0,
      length & 0xff,
      length >> 8,
      ~length & 0xff,
      (~length >> 8) & 0xff,
    ]);
  for await (const chunk of body)
    for (let at = 0; at < chunk.length; at += 0xffff) {
      const block = chunk.subarray(at, at + 0xffff);
      yield header(block.length, false);
      yield block;
    }
  yield header(0, true);
}

async function* archive(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Uint8Array> {
  const directory: Uint8Array[] = [];
  let offset = 0;
  for await (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const { time, date } = dosTime(entry.at);
    const start = offset;
    const head = record(
      [
        [0x04034b50, 4],
        [VERSION, 2],
        [FLAGS, 2],
        [DEFLATE, 2],
        [time, 2],
        [date, 2],
        [0, 4],
        [0, 4],
        [0, 4],
        [name.length, 2],
        [0, 2],
      ],
      name,
    );
    yield head;
    offset += head.length;

    let crc = 0;
    let size = 0;
    let packedSize = 0;
    const body = entry.body;
    const counted = (async function* () {
      for await (const chunk of body) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        yield chunk;
      }
    })();
    for await (const chunk of entry.packed ? stored(counted) : compressed(counted)) {
      packedSize += chunk.length;
      yield chunk;
    }
    const tail = record([
      [0x08074b50, 4],
      [crc, 4],
      [packedSize, 4],
      [size, 4],
    ]);
    yield tail;
    offset += packedSize + tail.length;
    if (offset > LIMIT || size > LIMIT || directory.length >= 0xfffe)
      throw new Error("this archive is too large for the ZIP format it is written in");

    directory.push(
      record(
        [
          [0x02014b50, 4],
          [VERSION, 2],
          [VERSION, 2],
          [FLAGS, 2],
          [DEFLATE, 2],
          [time, 2],
          [date, 2],
          [crc, 4],
          [packedSize, 4],
          [size, 4],
          [name.length, 2],
          [0, 2],
          [0, 2],
          [0, 2],
          [0, 2],
          [0, 4],
          [start, 4],
        ],
        name,
      ),
    );
  }
  const listed = directory.reduce((sum, part) => sum + part.length, 0);
  yield* directory;
  yield record([
    [0x06054b50, 4],
    [0, 2],
    [0, 2],
    [directory.length, 2],
    [directory.length, 2],
    [listed, 4],
    [offset, 4],
    [0, 2],
  ]);
}

/** The archive as a stream; it asks for the next entry only when the last one was taken. */
export function zip(entries: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  const chunks = archive(entries);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await chunks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}
