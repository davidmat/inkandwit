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

  it("keeps what a page marks as no language's to change, and ends a sentence at a comment", () => {
    // What a build writes into a page: a comment on each side, and a fact in an element of its own.
    const written =
      '<p>Free for now. <!--|-->Run by <span translate="no">Ada &amp; Co</span> in <span translate="no" data-fact="country">Peru</span>.<!--|--> Ask <a href="/s">here</a>.</p>';
    expect(pageMessages(written)).toEqual([
      "Free for now.",
      "Run by <1/> in <2/>.",
      "Ask <1>here</1>.",
    ]);
    const said = pageIn(written, (text) =>
      text.startsWith("Run by") ? "In <2/> betrieben von <1/>." : text,
    );
    expect(said).toContain(
      '<!--|-->In <span translate="no" data-fact="country">Peru</span> betrieben von <span translate="no">Ada &amp; Co</span>.<!--|-->',
    );
    expect(said).toContain("Free for now. <!--|-->");
    expect(said).toContain('<!--|--> Ask <a href="/s">here</a>.</p>');
  });

  it("refuses a page with an element left open", () => {
    expect(() => pageMessages("<p>One<p>Two</p>")).toThrow(/not closed/);
  });
});

describe("what the apps beside the web app say", () => {
  it("is found in each of them", () => {
    expect(findSite().size).toBeGreaterThan(100);
    // What the site's build writes of who runs it, in each form, with a fact as `<1/>`.
    expect(findSite().get("Run by one person in <1/>.")?.[0]?.near).toBe(
      "Run by one person in {country}.",
    );
    expect(
      findSite().has(
        "Write to <1/>. Say what you did, what happened, and whether it was on the web or on your iPhone. You get an answer from the person who runs Ink & Wit.",
      ),
    ).toBe(true);
    expect(findMail().size).toBeGreaterThan(40);
    expect(findExtension().has("Open in Ink & Wit")).toBe(true);
  });

  it("is in the API's file of e-mails as it is in the catalogues (`node src/cli.ts mail`)", () => {
    expect(readFileSync(join(ROOT, "apps/api/src/mail-words.gen.ts"), "utf8")).toBe(mailWords());
  });
});
