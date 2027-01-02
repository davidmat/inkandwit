/** What a page sent by the extension or the share sheet leaves out (#783, decision 1481). */
import { describe, expect, it } from "vitest";
import { botWall, extract } from "../src/index";
import { withoutUnread } from "../src/serialise";

describe("a page that is sent", () => {
  it("holds no script of the site's, no comment and no nonce", () => {
    const sent = withoutUnread(
      `<head><script>window.__ACCOUNT__ = {"email":"a@example.com","tag":"</p>"}</script><script nonce="n1" type="application/json" id="__NEXT_DATA__">{"token":"t"}</script><style nonce="n2">p > a { color: red }</style><!-- user 42 --></head><body><p title="a > b">1 &lt; 2</p><!--[if IE]><script src="/old.js"></script><![endif]--><svg viewBox="0 0 1 1"><script>draw()</script><path d="M0 0"></path></svg></body>`,
    );
    expect(sent).toBe(
      `<head><style>p > a { color: red }</style></head><body><p title="a > b">1 &lt; 2</p><svg viewBox="0 0 1 1"><path d="M0 0"></path></svg></body>`,
    );
  });

  it("holds nothing that stands in a form's fields", () => {
    const sent = withoutUnread(
      `<form><input type="hidden" name="csrf" value="secret1"><input value="secret2" type="password"><INPUT type="text" VALUE='secret3'><input type="checkbox" checked="" value=secret4><textarea name="reply">secret5 <b></textarea><noscript><input type="hidden" value="secret6"><script>secret7()</script><p>Shown</p></noscript><button value="go">Send</button></form>`,
    );
    expect(sent).not.toContain("secret");
    expect(sent).toBe(
      `<form><input type="hidden" name="csrf"><input type="password"><INPUT type="text"><input type="checkbox" checked=""><noscript><input type="hidden"><p>Shown</p></noscript><button value="go">Send</button></form>`,
    );
  });

  it("is not misled by an attribute that looks like markup", () => {
    const tag = `<p data-a=" value=&quot;x" data-b='<script>' data-c="<input value=1>">Text</p>`;
    expect(withoutUnread(tag)).toBe(tag);
  });

  it("keeps the scripts the extractor reads", () => {
    for (const script of [
      `<script type="application/ld+json">{"@type":"Article"}</script>`,
      `<script type="math/tex; mode=display" id="MathJax-Element-1">x < y</script>`,
      `<script>var ytInitialPlayerResponse = {"videoDetails":{}};</script>`,
      `<script src="https://gist.github.com/someone/abc123.js"></script>`,
      `<script src="https://datawrapper.dwcdn.net/abc12/embed.js" defer="" charset="utf-8"></script>`,
    ])
      expect(withoutUnread(script)).toBe(script);
  });

  it("keeps an article's own code in an editor, and no other box of text", () => {
    const editor = `<pre aria-hidden="true">let a = 1;</pre><textarea>let a = 1;</textarea>`;
    expect(withoutUnread(editor)).toBe(editor);
    expect(withoutUnread(`<p>Reply</p><textarea>draft</textarea>`)).toBe("<p>Reply</p>");
  });

  it("is still known as a bot check", () => {
    for (const [vendor, script] of [
      ["DataDome", `<script src="https://ct.captcha-delivery.com/c.js"></script>`],
      ["Cloudflare", `<script>window._cf_chl_opt={cvId: '3'};</script>`],
      ["HUMAN (PerimeterX)", `<script>window._pxAppId='PX1'</script><div id="captcha"></div>`],
      ["Imperva", `<script src="/_Incapsula_Resource?a=1"></script>`],
      ["AWS WAF", `<script>window.awsWafCookieDomainList = [];</script>`],
      ["AWS WAF", `<script>AwsWafIntegration.saveReferrer();</script>`],
    ] as const)
      expect(botWall(withoutUnread(`<html><body>${script}</body></html>`)), script).toBe(vendor);
  });

  it("is read as the whole page would be", async () => {
    const prose = "<p>Enough of an article that a reader would want to keep this text. </p>";
    const html = `<html><head><title>Forms</title><script>var user = {"id": 42}</script></head><body><article><h1>Forms</h1>${prose.repeat(12)}<form><input type="hidden" value="42"></form></article></body></html>`;
    const url = "https://app.test/forms";
    const [whole, sent] = [
      await extract({ url, html }),
      await extract({ url, html: withoutUnread(html) }),
    ];
    expect(sent.blocks).toEqual(whole.blocks);
    expect(sent.blocks.length).toBeGreaterThan(10);
  });
});
