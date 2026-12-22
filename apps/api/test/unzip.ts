/** Reads an archive as an unpacker does: from its directory at the end (`export.test.ts`). */
import { crc32 } from "node:zlib";

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Response(bytes).body?.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzip(archive: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(archive);
  const view = new DataView(archive);
  const end = archive.byteLength - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error("no end of the directory");
  const files = new Map<string, Uint8Array>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("no entry in the directory");
    const [crc, packed, size] = [16, 20, 24].map((o) => view.getUint32(at + o, true)) as [
      number,
      number,
      number,
    ];
    const length = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length));
    const start = view.getUint32(at + 42, true);
    if (view.getUint32(start, true) !== 0x04034b50) throw new Error(`${name}: no header`);
    const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
    const body = await inflate(bytes.subarray(from, from + packed));
    if (body.length !== size || crc32(body) !== crc) throw new Error(`${name}: damaged`);
    if (view.getUint32(from + packed, true) !== 0x08074b50) throw new Error(`${name}: no tail`);
    if (files.has(name)) throw new Error(`${name}: twice`);
    files.set(name, body);
    at += 46 + length;
  }
  return files;
}
