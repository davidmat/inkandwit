import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mailWords } from "../src/catalogue.ts";
import { pageIn, pageMessages } from "../src/page.ts";
import { findExtension, findMail, findSite, ROOT } from "../src/sources.ts";

describe("the words of a page (decision 1920)", () => {
  const PAGE = `<ul class="a">
    <li><strong>Lost it?</strong> Ask&nbsp;for
      <a href="/b">another</a>. <kbd>N</kbd></li>
    <li><a href="/">Home</a> <a href="/c" title="Our rules">Rules</a></li>
    <li>Write to <a href="mailto:a@b.c">a@b.c</a>.</li>
  </ul><img src="x.png" alt="A tree" /><i lang="la">Sapere aude.</i>`;

  it("are whole sentences, with the elements in them, and the attributes people hear", () => {
    expect(pageMessages(PAGE)).toEqual([
      "<1>Lost it?</1> Ask for <2>another</2>. <3/>",
      "Home",
      "Our rules",
      "Rules",
      "Write to <1/>.",
      "A tree",
    ]);
  });

  it("go back in the order of the language, and nothing else changes", () => {
    const said = pageIn(PAGE, (text) =>
      text.startsWith("<1>Lost") ? "<3/> <2>Nog één</2> & Ink & Wit <1>Kwijt?</1>" : text,
    );
    expect(said).toContain(
      '<li><kbd>N</kbd> <a href="/b">Nog één</a> &amp; Ink&nbsp;&amp;&nbsp;Wit <strong>Kwijt?</strong></li>',
    );
    expect(said).toContain('<a href="mailto:a@b.c">a@b.c</a>');
    expect(said).toContain('<i lang="la">Sapere aude.</i>');
  });

  it("refuses a page with an element left open", () => {
    expect(() => pageMessages("<p>One<p>Two</p>")).toThrow(/not closed/);
  });
});

describe("what the apps beside the web app say", () => {
  it("is found in each of them", () => {
    expect(findSite().size).toBeGreaterThan(100);
    expect(findMail().size).toBeGreaterThan(40);
    expect(findExtension().has("Open in Ink & Wit")).toBe(true);
  });

  it("is in the API's file of e-mails as it is in the catalogues (`node src/cli.ts mail`)", () => {
    expect(readFileSync(join(ROOT, "apps/api/src/mail-words.gen.ts"), "utf8")).toBe(mailWords());
  });
});
