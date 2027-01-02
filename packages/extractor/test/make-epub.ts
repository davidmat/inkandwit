/** Writes small, valid EPUB 3 files for tests. */
import { strToU8, zipSync } from "fflate";

/** A chapter: its body, or the whole file as it is in `raw`; `aside` is one out of reading order. */
export interface EpubChapter {
  file: string;
  html?: string;
  raw?: Uint8Array;
  aside?: boolean;
}

export function makeEpub(
  chapters: EpubChapter[],
  meta: { title: string; author: string | string[]; language: string },
  /** More files of the archive, or others in place of its own. */
  extra: Record<string, Uint8Array> = {},
): Uint8Array {
  const manifest = chapters
    .map((c, i) => `<item id="c${i}" href="text/${c.file}" media-type="application/xhtml+xml"/>`)
    .join("");
  const spine = chapters
    .map((c, i) => `<itemref idref="c${i}"${c.aside ? ' linear="no"' : ""}/>`)
    .join("");
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:test</dc:identifier>
    <dc:title>${meta.title}</dc:title>
    ${[meta.author]
      .flat()
      .map((author) => `<dc:creator>${author}</dc:creator>`)
      .join("")}
    <dc:language>${meta.language}</dc:language>
  </metadata>
  <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="cover" href="images/cover.jpg" media-type="image/jpeg"/>${manifest}</manifest>
  <spine><itemref idref="nav" linear="no"/>${spine}</spine>
</package>`;
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    "OEBPS/content.opf": strToU8(opf),
    "OEBPS/nav.xhtml": strToU8(
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li>Contents</li></ol></nav></body></html>`,
    ),
    "OEBPS/images/cover.jpg": new Uint8Array([0xff, 0xd8, 0xff]),
  };
  for (const c of chapters)
    files[`OEBPS/text/${c.file}`] =
      c.raw ??
      strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${c.html ?? ""}</body></html>`,
      );
  return zipSync({ ...files, ...extra });
}

export function sampleBook(): Uint8Array {
  return makeEpub(
    [
      {
        file: "one.xhtml",
        html: `<h1>Chapter One</h1><p>It was a <em>quiet</em> library, and <a href="two.xhtml#x">the next room</a> was quieter.</p><p><img src="../images/cover.jpg" alt="cover"/></p>`,
      },
      {
        file: "two.xhtml",
        html: `<h1>Chapter Two</h1><pre><code class="language-python">def shelve(book):\n    return book</code></pre><blockquote><p>Read slowly.</p></blockquote>`,
      },
    ],
    { title: "A Quiet Library", author: "Ann Author", language: "en" },
  );
}
