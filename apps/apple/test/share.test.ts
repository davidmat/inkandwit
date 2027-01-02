/** The script Safari runs in a shared page, as it is built, in a browser. */
import { readFile } from "node:fs/promises";
import { MAX_UPLOAD_BYTES } from "@library/schema";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

const file = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
type Shared = { url: string; title: string; html?: string };
declare const ExtensionPreprocessingJS: {
  run(given: { completionFunction: (page: Shared) => void }): void;
};

let browser: Browser;
beforeAll(async () => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  browser = await chromium.launch(executablePath ? { executablePath } : {});
});
afterAll(() => browser?.close());

async function share(html: string): Promise<Shared> {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ body: html, contentType: "text/html" }));
  await page.goto("https://app.test/article?a=1");
  await page.addScriptTag({ content: await file("InkAndWitShare/Page.js") });
  const shared = await page.evaluate(
    () => new Promise<Shared>((done) => ExtensionPreprocessingJS.run({ completionFunction: done })),
  );
  await page.close();
  return shared;
}

it("hands over the page as it is shown", async () => {
  const shared = await share(
    `<title>A page</title><p id="p">before</p><script>document.getElementById("p").textContent = "drawn by a script"</script>`,
  );
  expect(shared).toMatchObject({ url: "https://app.test/article?a=1", title: "A page" });
  expect(shared.html).toContain("drawn by a script");
});

it("leaves out the site's own scripts and what stands in a form (#783)", async () => {
  const shared = await share(
    `<title>A page</title><p>Shown</p><form><input type="hidden" value="secret1"><input type="password" value="secret2"><textarea>secret3</textarea></form><script>var account = "secret4"</script>`,
  );
  expect(shared.html).toContain("Shown");
  expect(shared.html).not.toContain("secret");
});

it("hands over the address alone of a page too large for a share sheet", async () => {
  const shared = await share(`<title>Long</title><p>${"word ".repeat(1_100_000)}</p>`);
  expect(shared.url).toBe("https://app.test/article?a=1");
  expect(shared.html).toBeUndefined();
});

it("is the script the app keeps a page with, in a function of its own", async () => {
  const page = await browser.newPage();
  await page.setContent("<title>Behind a sign-in</title><p>For members</p>");
  const script = await file("InkAndWit/Reader/keep.js");
  const shared = (await page.evaluate(
    `(async () => {${script}\nreturn await new Promise((done) => ExtensionPreprocessingJS.run({ completionFunction: done }));})()`,
  )) as Shared;
  expect(shared.html).toContain("For members");
  await page.close();
});

it("holds the app to the size the API takes", async () => {
  expect(MAX_UPLOAD_BYTES).toBe(95 * 1024 * 1024);
  expect(await file("Shared/API.swift")).toContain("static let maxUpload = 95 * 1024 * 1024");
});
