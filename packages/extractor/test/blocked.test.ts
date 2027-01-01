import { describe, expect, it } from "vitest";
import { visibleText } from "../src/blocked";
import { blockedText, botWall } from "../src/index";

/** The shape of the page DataDome served the Library's server for a New York Times article. */
const DATADOME = `<html lang="en"><head><title>nytimes.com</title><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body style="margin:0"><script data-cfasync="false">var dd={'rt':'c','cid':'TEST','host':'geo.captcha-delivery.com'}</script><script data-cfasync="false" src="https://ct.captcha-delivery.com/c.js"></script><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=TEST" title="DataDome CAPTCHA" width="100%" height="100%" frameborder="0"></iframe></body></html>`;

const CLOUDFLARE = `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title></head><body><div class="main-wrapper"><noscript>Enable JavaScript and cookies to continue</noscript></div><script>(function(){window._cf_chl_opt={cvId: '3'};}());</script></body></html>`;

/** The words of the page The Atlantic answers our server with, on 01/01/2027 (#694). */
const BLOCKED = `<!DOCTYPE html><html lang="en"><head><title>Your access has been blocked</title></head><body><main><h1>Your access has been blocked</h1><p>Our site's security protections triggered a block. If you think this was in error, email us at <a href="mailto:support@example.com">support@example.com</a>. Please include how you got to this webpage and the Cloudflare Ray ID located at the bottom of the page.</p><p>Cloudflare Ray ID: <span>a73045cafb6e5e16</span></p></main></body></html>`;

const ARTICLE_WITH_VENDOR_SCRIPTS = `<html><head><title>A long read</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script><script src="https://js.datadome.co/tags.js"></script></head><body><article><h1>A long read</h1>${"<p>Plenty of real article text in this paragraph, the kind a reader came for. </p>".repeat(40)}</article><script>var dd={host:'geo.captcha-delivery.com'}</script></body></html>`;

describe("bot walls", () => {
  it("recognises a DataDome captcha page", () => {
    expect(botWall(DATADOME)).toBe("DataDome");
  });

  it("recognises a Cloudflare interstitial", () => {
    expect(botWall(CLOUDFLARE)).toBe("Cloudflare");
  });

  it("recognises Cloudflare's block page in a site's own words (#694)", () => {
    expect(botWall(BLOCKED)).toBe("Cloudflare");
    expect(
      botWall(
        "<html><head><title>Access denied</title></head><body><h1>Sorry, you have been blocked</h1><p>Cloudflare Ray ID: <strong>a73045cafb6e5e16</strong></p></body></html>",
      ),
    ).toBe("Cloudflare");
  });

  it("knows a block page inside the site's menus by the text extracted from it", () => {
    expect(botWall(BLOCKED.replace("<main>", `<nav>${"Politics ".repeat(300)}</nav><main>`))).toBe(
      null,
    );
    expect(blockedText(visibleText(BLOCKED))).toBe("Cloudflare");
  });

  it("leaves a page that writes about Ray IDs alone", () => {
    const about = "A Ray ID is the number Cloudflare gives every request.";
    expect(botWall(`<html><body><p>${about}</p></body></html>`)).toBeNull();
    expect(blockedText(about)).toBeNull();
    expect(blockedText(`${"Real text of an article. ".repeat(80)}Ray ID: a73045cafb6e5e16`)).toBe(
      null,
    );
  });

  it("never calls a page with an article's worth of text a wall, whatever scripts it loads", () => {
    expect(botWall(ARTICLE_WITH_VENDOR_SCRIPTS)).toBeNull();
  });

  it("leaves a short ordinary page alone", () => {
    expect(
      botWall("<html><head><title>Note</title></head><body><p>Short.</p></body></html>"),
    ).toBeNull();
  });
});

describe("bot walls on hostile pages (#252)", () => {
  const quick = (html: string) => {
    const start = performance.now();
    const vendor = botWall(html);
    return { vendor, ms: performance.now() - start };
  };

  it("reads many unclosed scripts in linear time", () => {
    const { ms } = quick("<script>".repeat(50_000));
    expect(ms).toBeLessThan(500);
  });

  it("reads a repeated first token of a two-token wall in linear time", () => {
    expect(quick("_pxAppId ".repeat(50_000)).ms).toBeLessThan(500);
    expect(quick("<title>Access Denied</title>".repeat(20_000)).ms).toBeLessThan(500);
  });

  it("still names the two-token walls", () => {
    expect(
      botWall("<html><script>window._pxAppId='PX1'</script><div id='captcha'></div></html>"),
    ).toBe("HUMAN (PerimeterX)");
    expect(
      botWall(
        '<html><head><title>Access Denied</title></head><body>Reference <a href="https://errors.edgesuite.net/x">#18</a></body></html>',
      ),
    ).toBe("Akamai");
  });
});

describe("visible text beside non-ASCII capitals (#252)", () => {
  it("finds a script's end after letters that change length in lower case", () => {
    const html = `<p>${"İ".repeat(40)}</p><script>${"var hidden = 1;".repeat(200)}</script><p>Seen</p>`;
    const text = visibleText(html);
    expect(text).toContain("Seen");
    expect(text).not.toContain("hidden");
  });
});

describe("a stray hidden tag (#252)", () => {
  it("hides only itself, so a long article with an unclosed template is still an article", () => {
    const html = `<html><body><template><article>${"<p>Real article text, the kind a reader came for, and plenty of it. </p>".repeat(40)}</article><p>Security note: px-captcha</p></body></html>`;
    expect(botWall(html)).toBeNull();
  });

  it("does not take a longer tag name for the closing tag", () => {
    expect(visibleText("<script>a</scripty>hidden</script><p>Seen</p>")).toBe("Seen");
  });
});
