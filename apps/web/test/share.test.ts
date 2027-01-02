// @vitest-environment node
/**
 * Sharing in and out, and file handling, in Chromium (epic #131, part 5; decisions 487 and 488):
 * the built app with the API answered from the screens' fixtures.
 */
import type { BrowserContext } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makePdf } from "../../../packages/extractor/test/make-pdf.ts";
import { type BuiltApp, startBuiltApp } from "./built-app";

vi.setConfig({ testTimeout: 90_000 });

let app: BuiltApp;

beforeAll(async () => {
  app = await startBuiltApp({ main: {} });
}, 180_000);

afterAll(async () => {
  await app?.close();
});

/** Calls that change something: a link check is a POST that only reads (decision 851). */
const changes = () => app.calls.filter((c) => c.method !== "GET" && c.path !== "/links/check");

async function open(path: string, setup?: (context: BrowserContext) => Promise<void>) {
  app.signIn("u1");
  const context = await app.browser.newContext();
  await setup?.(context);
  const page = await context.newPage();
  app.calls.length = 0;
  await page.goto(`${app.origin}${path}`);
  return { context, page };
}

describe("sharing in", () => {
  it("fills the Add dialog from /share?url= and saves only on Save", async () => {
    const { context, page } = await open(
      `/share?title=A+post&url=${encodeURIComponent("https://example.com/shared")}`,
    );
    try {
      const field = page.getByPlaceholder(/Paste links/);
      await expect.poll(() => field.inputValue()).toBe("https://example.com/shared");
      // Save has focus, so one press saves; until then nothing changes.
      await expect
        .poll(() => page.evaluate(() => document.activeElement?.textContent?.trim()))
        .toBe("Save");
      await page.waitForLoadState("networkidle");
      expect(changes()).toEqual([]);
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").getByText("Saved 1 item.").waitFor();
      expect(changes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /items"]);
      expect((changes()[0]?.body as { url?: string } | undefined)?.url).toBe(
        "https://example.com/shared",
      );
    } finally {
      await context.close();
    }
  });

  it("finds a link in the shared text, and opens an empty dialog without one", async () => {
    const { context, page } = await open(
      `/share?text=${encodeURIComponent("Read this: https://example.com/in-text.")}`,
    );
    try {
      const field = page.getByPlaceholder(/Paste links/);
      await expect.poll(() => field.inputValue()).toBe("https://example.com/in-text");
      // A second share while the app is on /share (an in-app navigation) replaces the first.
      await page.evaluate(() => {
        const link = document.createElement("a");
        link.href = "/share?url=https%3A%2F%2Fexample.com%2Fsecond";
        link.textContent = "second share";
        document.body.append(link);
        link.click();
      });
      await expect.poll(() => field.inputValue()).toBe("https://example.com/second");
      await page.goto(`${app.origin}/share`);
      await expect.poll(() => field.inputValue()).toBe("");
      await page.waitForLoadState("networkidle");
      expect(changes()).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("uploads a PDF handed to the launch queue", async () => {
    const pdf = makePdf([{ texts: [{ text: "Opened with Library", x: 72, y: 100, size: 18 }] }]);
    const { context, page } = await open("/share?open=file", async (ctx) => {
      // The launch queue exists only in an installed app: a stand-in hands the file over.
      await ctx.addInitScript(() => {
        const consumers: ((params: unknown) => void)[] = [];
        // Chromium has its own (read-only) launchQueue, so the stand-in is defined over it.
        Object.defineProperty(window, "launchQueue", {
          configurable: true,
          value: { setConsumer: (fn: (params: unknown) => void) => consumers.push(fn) },
        });
        (window as unknown as { launch: (bytes: number[]) => void }).launch = (bytes) => {
          const file = new File([new Uint8Array(bytes)], "paper.pdf", { type: "application/pdf" });
          for (const fn of consumers) fn({ files: [{ getFile: async () => file }] });
        };
      });
    });
    try {
      // Opened for a file, the app waits for the launch queue rather than open an empty dialog.
      await page.getByText("Dana").first().waitFor();
      await expect(page.getByPlaceholder(/Paste links/).count()).resolves.toBe(0);
      await page.evaluate((bytes) => {
        (window as unknown as { launch: (b: number[]) => void }).launch(bytes);
      }, Array.from(pdf));

      await expect
        .poll(() => changes().map((c) => `${c.method} ${c.path}`))
        .toEqual(["POST /uploads"]);
      await page.getByRole("dialog").getByText("Saved 1 item.").waitFor();
      // A second file opened meanwhile waits: the first one's answer stays until the dialog closes.
      await page.evaluate((bytes) => {
        (window as unknown as { launch: (b: number[]) => void }).launch(bytes);
      }, Array.from(pdf));
      await page.waitForTimeout(300);
      expect(changes().filter((c) => c.path === "/uploads")).toHaveLength(1);
      await page.getByRole("dialog").getByText("Saved 1 item.").waitFor();
      await page.keyboard.press("Escape");
      await expect.poll(() => changes().filter((c) => c.path === "/uploads").length).toBe(2);
    } finally {
      await context.close();
    }
  });
});

describe("sharing out", () => {
  it("uses the share sheet for an item and a draft where there is one", async () => {
    const { context, page } = await open("/items/a1", async (ctx) => {
      await ctx.addInitScript(() => {
        const shared: unknown[] = [];
        Object.assign(window, { shared });
        Object.defineProperty(navigator, "share", {
          value: async (data: unknown) => {
            shared.push(data);
          },
        });
      });
    });
    try {
      await page.getByRole("button", { name: "More for this item" }).click();
      await page.getByRole("button", { name: "Share", exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { shared: unknown[] }).shared))
        .toEqual([
          { title: "The bitter lesson, revisited", url: expect.stringMatching(/^https?:/) },
        ]);
      await page.goto(`${app.origin}/desk/drafts/dr1`);
      await page.getByRole("button", { name: "Share", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(() => (window as unknown as { shared: { text?: string }[] }).shared.length),
        )
        .toBe(1);
      // A changed draft is shared as the editor shows it, straight from the press, then saved.
      app.calls.length = 0;
      await page.getByRole("textbox", { name: "Title" }).fill("Changed before sharing");
      await page.getByRole("button", { name: "Share", exact: true }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as { shared: { title?: string }[] }).shared.map((s) => s.title),
          ),
        )
        .toEqual([expect.any(String), "Changed before sharing"]);
      await expect
        .poll(() => app.calls.some((c) => c.method !== "GET" && c.path === "/drafts/dr1"))
        .toBe(true);
    } finally {
      await context.close();
    }
  });

  it("copies the link where there is no share sheet", async () => {
    const { context, page } = await open("/items/a1", async (ctx) => {
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, "share", { value: undefined });
      });
    });
    try {
      await page.getByRole("button", { name: "More for this item" }).click();
      await page.getByRole("button", { name: "Share", exact: true }).click();
      await page.getByText("Link copied.").waitFor({ state: "attached" });
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:/);
    } finally {
      await context.close();
    }
  });
});
