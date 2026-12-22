/**
 * What every answer of the API tells a browser (milestone 21, decision 1085): an answer is data,
 * so nothing in it loads, runs or is framed, and its type is never guessed. A page and a file of
 * the API have policies of their own, which stay.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { call, createUser } from "./helpers";

const DATA = "default-src 'none'; frame-ancestors 'none'";

describe("the API's security headers", () => {
  it("are on every kind of answer, a refusal and an error too", async () => {
    const { cookie } = await createUser();
    const extension = env.EXTENSION_ORIGINS.split(",")[0]?.replace("chrome-extension://", "");
    const answers = {
      open: await call("/health"),
      "signed out": await call("/me"),
      "signed in": await call("/items", { cookie }),
      "not there": await call("/no-such-route", { cookie }),
      "not an item": await call("/items/none", { cookie }),
      retired: await call("/mcp"),
      "a form's answer": await call("/invite-requests", { method: "POST", redirect: "manual" }),
      "a redirect": await call("/admin-sign-in", { redirect: "manual" }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      expect(answer.headers.get("Content-Security-Policy"), name).toBe(DATA);
      expect(answer.headers.get("X-Content-Type-Options"), name).toBe("nosniff");
      expect(answer.headers.get("Referrer-Policy"), name).toBe("no-referrer");
      expect(answer.headers.get("Strict-Transport-Security"), name).toMatch(/^max-age=\d{8}/);
    }
    // The one page the API draws runs its own script alone, and is framed by nobody.
    const page = await call(`/extension-sign-in?extension=${extension}`, { cookie });
    expect(page.status).toBe(200);
    const policy = page.headers.get("Content-Security-Policy");
    expect(policy).toContain("script-src 'nonce-");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(page.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
