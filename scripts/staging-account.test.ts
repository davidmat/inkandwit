/**
 * The staging test account's script (decision 940): it talks to staging or a local run and never
 * to production, and its passkey passes the checks the API makes, with the same library
 * (`@simplewebauthn/server`), both when the account is made and at every sign-in after.
 */
import { readFileSync } from "node:fs";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { webOrigin } from "./create-invite.ts";
import {
  inviteToken,
  register,
  SESSION_COOKIE,
  signIn,
  storageState,
  targetFor,
  targets,
} from "./staging-account.ts";

const config = readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8");
const known = targets(config);
const staging = known.staging;

describe("where the test account may be", () => {
  it("is staging, as the API's configuration names it, or a local run", () => {
    expect(staging).toEqual({
      web: "https://members.stage.inkandwit.app",
      api: "https://api.stage.inkandwit.app",
    });
    expect(known.local.web).toBe("http://localhost:5173");
    expect(targetFor("https://members.stage.inkandwit.app/register", known)).toBe(staging);
  });

  it("is never production, nor any other place", () => {
    const production = webOrigin(config, "production");
    expect(production).toBe("https://members.inkandwit.app");
    for (const web of [production, "https://inkandwit.app", "https://admin.stage.inkandwit.app"])
      expect(() => targetFor(web, known), web).toThrow(/never used anywhere else/);
    for (const target of Object.values(known))
      expect(new URL(target.api).hostname).toMatch(/(^|\.)stage\.inkandwit\.app$|^localhost$/);
  });

  it("reads the invite from the link's fragment", () => {
    expect(inviteToken("https://members.stage.inkandwit.app/register#invite=abc")).toEqual({
      web: "https://members.stage.inkandwit.app",
      token: "abc",
    });
    expect(() => inviteToken("https://members.stage.inkandwit.app/register")).toThrow();
  });
});

/**
 * A stand-in for the API's passkey routes: the same options and the same checks as
 * `apps/api/src/auth.ts`, with the passkey's public key kept as the API keeps it.
 */
function standInApi() {
  const rpID = new URL(staging.web).hostname;
  const challenges = new Map<string, string>();
  const stored: { id: string; publicKey: Uint8Array<ArrayBuffer>; counter: number }[] = [];
  const asked: { path: string; origin: string | null }[] = [];
  let sessions = 0;
  const session = () =>
    `${SESSION_COOKIE}=token${++sessions}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax`;
  const json = (body: unknown, cookie?: string) =>
    new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", ...(cookie ? { "Set-Cookie": cookie } : {}) },
    });
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe(staging.api);
    asked.push({ path: url.pathname, origin: new Headers(init?.headers).get("Origin") });
    const body = JSON.parse(String(init?.body ?? "{}"));
    switch (url.pathname) {
      case "/auth/register/options": {
        expect(body).toEqual({ token: "invite-token", name: "Claude (test)" });
        const options = await generateRegistrationOptions({
          rpName: "Ink & Wit",
          rpID,
          userName: body.name,
          userID: new TextEncoder().encode("user-1"),
          attestationType: "none",
          authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
        });
        challenges.set("r1", options.challenge);
        return json({ challengeId: "r1", options, name: body.name });
      }
      case "/auth/register/verify": {
        const verification = await verifyRegistrationResponse({
          response: body.response,
          expectedChallenge: challenges.get(body.challengeId) ?? "",
          expectedOrigin: staging.web,
          expectedRPID: rpID,
          requireUserVerification: false,
        });
        const credential = verification.registrationInfo?.credential;
        if (!verification.verified || !credential) return new Response("refused", { status: 400 });
        expect(verification.registrationInfo?.userVerified).toBe(true);
        stored.push({ ...credential });
        return json({ id: "user-1", name: body.name }, session());
      }
      case "/auth/sign-in/options": {
        const options = await generateAuthenticationOptions({ rpID });
        challenges.set(`s${sessions}`, options.challenge);
        return json({ challengeId: `s${sessions}`, options });
      }
      case "/auth/sign-in/verify": {
        const credential = stored.find((c) => c.id === body.response.id);
        if (!credential) return new Response("unknown passkey", { status: 401 });
        const verification = await verifyAuthenticationResponse({
          response: body.response,
          expectedChallenge: challenges.get(body.challengeId) ?? "",
          expectedOrigin: staging.web,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential,
        }).catch(() => null);
        if (!verification?.verified) return new Response("refused", { status: 401 });
        credential.counter = verification.authenticationInfo.newCounter;
        return json({ id: "user-1", name: "Claude (test)" }, session());
      }
    }
    return new Response("not found", { status: 404 });
  });
  return { fetch, asked };
}

describe("the test account's passkey", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes the account through registration, then signs in again and again from the file", async () => {
    const api = standInApi();
    vi.stubGlobal("fetch", api.fetch);
    const kept: unknown[] = [];
    const made = await register(staging, "invite-token", "Claude (test)", (passkey) =>
      kept.push({ ...passkey, verifyAsked: api.asked.some((a) => a.path.endsWith("/verify")) }),
    );
    // The passkey is handed over to be kept before the account is asked for.
    expect(kept).toEqual([
      expect.objectContaining({ credentialId: made.credentialId, verifyAsked: false }),
    ]);
    expect(made).toMatchObject({
      web: staging.web,
      api: staging.api,
      account: { id: "user-1", name: "Claude (test)" },
    });
    // What is kept is plain JSON: the next thread reads it from the file.
    const saved = JSON.parse(JSON.stringify(made));
    for (const expected of ["token2", "token3"]) {
      const signedIn = await signIn(staging, saved);
      expect(signedIn.account).toEqual({ id: "user-1", name: "Claude (test)" });
      expect(signedIn.session).toEqual({ token: expected, maxAge: 2592000 });
    }
    // Every request says it comes from the web app, as the browser's would.
    expect(new Set(api.asked.map((a) => a.origin))).toEqual(new Set([staging.web]));
  });

  it("is refused by a host it was not made for", async () => {
    const api = standInApi();
    vi.stubGlobal("fetch", api.fetch);
    const passkey = await register(staging, "invite-token", "Claude (test)");
    await expect(
      signIn(staging, { ...passkey, web: "https://members.inkandwit.app" }),
    ).rejects.toThrow(/sign-in: 401/);
  });

  it("gives a browser the session as a Playwright storage state on the API's host", () => {
    const state = storageState(staging, { token: "abc", maxAge: 60 });
    expect(state.origins).toEqual([]);
    expect(state.cookies).toEqual([
      expect.objectContaining({
        name: "__Host-session",
        value: "abc",
        domain: "api.stage.inkandwit.app",
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      }),
    ]);
  });
});
