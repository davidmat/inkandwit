import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { EPUB_LIMITS, type EpubLimits, extractEpub } from "../src/epub";
import { makeEpub, sampleBook } from "./make-epub";

describe("EPUB extraction", () => {
  it("reads the chapters in spine order as content blocks, with the book's metadata", () => {
    const book = extractEpub(sampleBook());
    expect(book.title).toBe("A Quiet Library");
    expect(book.author).toBe("Ann Author");
    expect(book.language).toBe("en");
    expect(book.blocks).toEqual([
      { type: "heading", level: 1, content: [{ text: "Chapter One" }] },
      {
        type: "paragraph",
        content: [
          { text: "It was a " },
          { text: "quiet", marks: ["italic"] },
          { text: " library, and the next room was quieter." },
        ],
      },
      { type: "image", src: "epub-image:1-cover.jpg", alt: "cover" },
      { type: "heading", level: 1, content: [{ text: "Chapter Two" }] },
      { type: "code", language: "python", text: "def shelve(book):\n    return book" },
      { type: "quote", blocks: [{ type: "paragraph", content: [{ text: "Read slowly." }] }] },
    ]);
  });

  it("keeps the book's images with their bytes (decision 217)", () => {
    const book = extractEpub(sampleBook());
    expect(book.images).toEqual([
      { name: "1-cover.jpg", mediaType: "image/jpeg", data: new Uint8Array([0xff, 0xd8, 0xff]) },
    ]);
  });

  it("reads a book whose image address has a malformed escape", () => {
    const book = extractEpub(
      makeEpub(
        [
          {
            file: "one.xhtml",
            html: `<h1>One</h1><p>Text.</p><p><img src="a%zz.png" alt="broken"/></p><p><img src="../images/cover.jpg" alt="cover"/></p>`,
          },
        ],
        { title: "Broken", author: "A", language: "en" },
      ),
    );
    expect(book.images.map((i) => i.name)).toEqual(["1-cover.jpg"]);
    expect(book.blocks.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("refuses a file that is not an EPUB", () => {
    expect(() => extractEpub(new Uint8Array([1, 2, 3]))).toThrow();
  });
});

/** A book from its package document's manifest and spine, and the files they name. */
function rawBook(manifest: string, spine: string, files: Record<string, Uint8Array>): Uint8Array {
  return zipSync({
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
    ),
    "content.opf": strToU8(
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest>${manifest}</manifest><spine>${spine}</spine></package>`,
    ),
    ...files,
  });
}

const chapter = (body: string) =>
  strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`);

describe("EPUB limits (#251)", () => {
  it("leaves out a chapter that unpacks past its limit, without unpacking it, and keeps the rest", () => {
    const bomb = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/><itemref idref="b"/>`,
      { "a.xhtml": new Uint8Array(EPUB_LIMITS.fileBytes + 1), "b.xhtml": chapter("<p>Kept.</p>") },
    );
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const book = extractEpub(bomb);
    expect(book.blocks).toEqual([{ type: "paragraph", content: [{ text: "Kept." }] }]);
    expect(book.chaptersLeftOut).toBe(1);
  });

  it("refuses a book whose package document unpacks past the chapter limit", () => {
    const bomb = zipSync({
      "META-INF/container.xml": strToU8(
        `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
      ),
      "content.opf": new Uint8Array(EPUB_LIMITS.chapterBytes + 1),
    });
    expect(() => extractEpub(bomb)).toThrow(/too large/);
  });

  it("leaves out an image that unpacks past the file limit, keeping its text", () => {
    const book = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="i" href="p.png" media-type="image/png"/>`,
      `<itemref idref="a"/>`,
      {
        "a.xhtml": chapter(`<p>See:</p><img src="p.png" alt="A picture"/>`),
        "p.png": new Uint8Array(EPUB_LIMITS.fileBytes + 1),
      },
    );
    expect(book.byteLength).toBeLessThan(1024 * 1024);
    const read = extractEpub(book);
    expect(read.images).toEqual([]);
    expect(read.blocks[0]).toEqual({ type: "paragraph", content: [{ text: "See:" }] });
  });

  it("reads files stored without compression as well as deflated ones", () => {
    const book = zipSync(
      {
        "META-INF/container.xml": strToU8(
          `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>`,
        ),
        "content.opf": [
          strToU8(
            `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`,
          ),
          { level: 0 },
        ],
        "a.xhtml": chapter("<p>Stored.</p>"),
      },
      { comment: "a zip comment" },
    );
    expect(extractEpub(book).blocks).toEqual([
      { type: "paragraph", content: [{ text: "Stored." }] },
    ]);
  });

  it("reads a chapter the spine names many times only once", () => {
    const book = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/>`.repeat(5_000),
      { "a.xhtml": chapter("<p>Once only.</p>") },
    );
    expect(extractEpub(book).blocks).toEqual([
      { type: "paragraph", content: [{ text: "Once only." }] },
    ]);
  });

  it("reads a name with a bare percent sign, and finds nothing on Object's prototype", () => {
    const book = rawBook(
      `<item id="a" href="100%.xhtml" media-type="application/xhtml+xml"/><item id="b" href="toString" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/><itemref idref="b"/>`,
      { "100%.xhtml": chapter("<p>Full.</p>") },
    );
    expect(extractEpub(book).blocks).toEqual([{ type: "paragraph", content: [{ text: "Full." }] }]);
  });

  it("keeps only an image type the library serves, whatever the manifest says", () => {
    const book = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="i" href="p.png" media-type="image/png&#13;&#10;X-Evil: 1"/>`,
      `<itemref idref="a"/>`,
      {
        "a.xhtml": chapter(`<p>See:</p><img src="p.png" alt="A picture"/>`),
        "p.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
    );
    expect(extractEpub(book).images.map((i) => i.mediaType)).toEqual(["image/png"]);
  });

  const small = (over: Partial<EpubLimits>): EpubLimits => ({ ...EPUB_LIMITS, ...over });
  const twoChapters = () =>
    rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="i" href="p.png" media-type="image/png"/>`,
      `<itemref idref="a"/><itemref idref="b"/>`,
      {
        "a.xhtml": chapter(`<p>One.</p><img src="p.png" alt="A picture"/>`),
        "b.xhtml": chapter("<p>Two.</p>"),
        "p.png": new Uint8Array(4096),
      },
    );

  it("refuses an archive with too many files", () => {
    expect(() => extractEpub(twoChapters(), small({ entries: 3 }))).toThrow(/too many files/);
  });

  it("stops at the chapter limit and leaves out images past theirs", () => {
    const book = extractEpub(twoChapters(), small({ chapters: 1, images: 0 }));
    expect(book.blocks).toEqual([{ type: "paragraph", content: [{ text: "One." }] }]);
    expect(book.images).toEqual([]);
    // The chapter past the limit is counted, so the trace and the log say the book was cut, and
    // so is the image.
    expect(book.chaptersLeftOut).toBe(1);
    expect(book.imagesLeftOut).toBe(1);
    expect(extractEpub(twoChapters()).imagesLeftOut).toBe(0);
  });

  it("leaves out a chapter that would not fit in what is left of the total, and keeps the rest", () => {
    const data = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/><itemref idref="b"/>`,
      { "a.xhtml": chapter(`<p>${"x".repeat(4000)}</p>`), "b.xhtml": chapter("<p>Kept.</p>") },
    );
    // Under the chapter limit, but five times its size does not fit beside the book itself.
    const book = extractEpub(
      data,
      small({ chapterBytes: 8000, totalBytes: data.byteLength + 5 * 1000 }),
    );
    expect(book.blocks).toEqual([{ type: "paragraph", content: [{ text: "Kept." }] }]);
    expect(book.chaptersLeftOut).toBe(1);
  });

  it("keeps room for the text: images never use up what a later chapter needs", () => {
    const data = twoChapters();
    // Room for the book, its one image and parsing one chapter of up to 2 KB (five times its
    // size): everything is read.
    const room = 5 * 2048;
    const roomy = extractEpub(
      data,
      small({ chapterBytes: 2048, totalBytes: data.byteLength + 4096 + room }),
    );
    expect(roomy.blocks.map((b) => b.type)).toEqual(["paragraph", "image", "paragraph"]);
    expect(roomy.images).toHaveLength(1);
    // A little less: the image is left out, and both chapters are still read.
    const tight = extractEpub(
      data,
      small({ chapterBytes: 2048, totalBytes: data.byteLength + room }),
    );
    expect(tight.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    expect(tight.images).toEqual([]);
    expect(tight.imagesLeftOut).toBe(1);
  });

  it("reads a chapter up to its limit, counting what parsing it holds, and leaves out a larger one", () => {
    const sized = (bytes: number) =>
      rawBook(
        `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>`,
        `<itemref idref="a"/>`,
        { "a.xhtml": chapter(`<p>${"x".repeat(bytes)}</p>`) },
      );
    const limit = 4096;
    const fits = sized(limit - 400);
    expect(
      extractEpub(fits, small({ chapterBytes: limit, totalBytes: fits.byteLength + 5 * limit }))
        .blocks,
    ).toHaveLength(1);
    expect(extractEpub(sized(limit + 1), small({ chapterBytes: limit }))).toMatchObject({
      blocks: [],
      chaptersLeftOut: 1,
    });
    // Parsing it would pass the total, though its bytes alone would not: left out, not refused.
    expect(
      extractEpub(fits, small({ chapterBytes: limit, totalBytes: fits.byteLength + 2 * limit })),
    ).toMatchObject({ blocks: [], chaptersLeftOut: 1 });
  });

  it("stops inflating at the work budget, kept or not, and counts the chapters left out", () => {
    // Three chapters of about 3 KB, each read and dropped: only the total inflated grows.
    const body = (n: number) => chapter(`<p>${String(n).repeat(3000)}</p>`);
    const data = rawBook(
      `<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/><itemref idref="b"/><itemref idref="c"/>`,
      { "a.xhtml": body(1), "b.xhtml": body(2), "c.xhtml": body(3) },
    );
    const all = extractEpub(data);
    expect(all.blocks).toHaveLength(3);
    // Room for the package files and two chapters, not three.
    const book = extractEpub(data, small({ inflatedBytes: 2_000 + 2 * 3_100 }));
    expect(book.blocks).toHaveLength(2);
    expect(book.chaptersLeftOut).toBe(1);
  });

  it("reads a file name as Latin-1 when its entry does not say UTF-8, as unzip tools do", () => {
    const data = rawBook(
      `<item id="a" href="ch&#xC3;&#xA9;.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="a"/>`,
      { "ch\u00e9.xhtml": chapter("<p>Found.</p>") },
    );
    // Clear the UTF-8 flag (bit 11) of every entry in the central directory: the name's bytes
    // (c3 a9) now stand for two Latin-1 characters.
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let at = 0; at + 4 <= data.length; at++)
      if (view.getUint32(at, true) === 0x02014b50)
        view.setUint16(at + 8, view.getUint16(at + 8, true) & ~0x800, true);
    expect(extractEpub(data).blocks).toEqual([
      { type: "paragraph", content: [{ text: "Found." }] },
    ]);
  });

  it("does not count spine items whose file is missing against the chapter limit", () => {
    const data = rawBook(
      `<item id="x" href="gone-1.xhtml" media-type="application/xhtml+xml"/><item id="y" href="gone-2.xhtml" media-type="application/xhtml+xml"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>`,
      `<itemref idref="x"/><itemref idref="y"/><itemref idref="a"/>`,
      { "a.xhtml": chapter("<p>Real.</p>") },
    );
    const book = extractEpub(data, small({ chapters: 1 }));
    expect(book.blocks).toEqual([{ type: "paragraph", content: [{ text: "Real." }] }]);
    expect(book.chaptersLeftOut).toBe(0);
  });

  it("counts the book itself toward the total, and leaves out an image that would pass it", () => {
    const data = twoChapters();
    const book = extractEpub(data, small({ totalBytes: data.byteLength + 8192 }));
    expect(book.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    expect(book.images).toEqual([]);
    expect(() => extractEpub(data, small({ totalBytes: data.byteLength }))).toThrow(
      /too large unpacked/,
    );
  });

  it("keeps a drawing in a chapter, and not the frame of a cover (decision 1063)", () => {
    const words = '<text x="10" y="40">Shelf</text><rect width="300" height="100"/>';
    const book = extractEpub(
      makeEpub(
        [
          {
            file: "cover.xhtml",
            html: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="600" height="800" viewBox="0 0 600 800"><image width="600" height="800" xlink:href="../images/cover.jpg"/></svg><p>One.</p>',
          },
          {
            file: "two.xhtml",
            html: `<figure><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><title>A shelf</title>${words}</svg><figcaption>Where it <a href="cover.xhtml">stands</a>.</figcaption></figure>`,
          },
        ],
        { title: "Shelves", author: "Ann Author", language: "en" },
      ),
    );
    expect(book.blocks).toEqual([
      { type: "paragraph", content: [{ text: "One." }] },
      {
        type: "image",
        src: expect.stringMatching(/^data:image\/svg\+xml;base64,/),
        alt: "A shelf",
        caption: [{ text: "Where it stands." }],
      },
    ]);
    expect(book.images).toEqual([]);
  });
});
