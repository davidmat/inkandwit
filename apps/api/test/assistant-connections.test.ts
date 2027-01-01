/**
 * The assistants connected to an account (decision 1493): recorded as the owner approves, shown
 * and ended in Membership, and refused from then on. The connector's half, which revokes the
 * grant, is tested in apps/mcp; that a removed way to sign in ends them is tested with each way.
 */
import { env } from "cloudflare:test";
import { AssistantConnections } from "@library/schema";
import { describe, expect, it } from "vitest";
import {
  connectionOpen,
  disconnectAssistant,
  endWhatWasOpened,
  shownName,
  TAKEN_UP_UNTIL,
} from "../src/assistant-connections";
import { AssistantService, SIGN_IN_PARAM } from "../src/assistant-service";
import { newId } from "../src/util";
import { call, createUser, settleBackground, testEnv } from "./helpers";
import { mailTo } from "./mail";

const waiting: Promise<unknown>[] = [];
const service = () =>
  new AssistantService(
    {
      waitUntil: (work: Promise<unknown>) => void waiting.push(work),
      passThroughOnException() {},
      props: {},
    } as unknown as ExecutionContext,
    testEnv,
  );

const REQUEST = new URL("/authorize?client_id=abc&state=xyz", env.MCP_ORIGIN).href;

async function ticketFor(cookie: string): Promise<string> {
  const response = await call(`/assistant-sign-in?continue=${encodeURIComponent(REQUEST)}`, {
    redirect: "manual",
    cookie,
  });
  return new URL(response.headers.get("Location") ?? "").searchParams.get(SIGN_IN_PARAM) ?? "";
}

/** What the connector does when the owner presses Allow. */
async function connect(cookie: string, clientName = "Claude") {
  const connection = { id: crypto.randomUUID(), clientName };
  const user = await service().signIn(await ticketFor(cookie), REQUEST, true, connection);
  return { connection, user };
}

const list = async (cookie: string) =>
  AssistantConnections.parse(await (await call("/membership/assistants", { cookie })).json())
    .connections;
const disconnect = (id: string, cookie: string) =>
  call(`/membership/assistants/${id}`, { method: "DELETE", cookie });

describe("connected assistants", () => {
  it("lists one by its name, the day it connected and when it last called", async () => {
    const member = await createUser("Fay");
    expect(await list(member.cookie)).toEqual([]);
    const { connection } = await connect(member.cookie);
    expect(await list(member.cookie)).toEqual([
      { id: connection.id, name: "Claude", connectedAt: expect.any(Number), lastUsedAt: null },
    ]);
    // A call soon after writes nothing; one an hour later is its last use.
    expect(await service().userActive(member.id, connection)).toBe(true);
    expect((await list(member.cookie))[0]?.lastUsedAt).toBeNull();
    const later = Date.now() + 2 * 3600_000;
    expect(await connectionOpen(env.DB, member.id, connection, later)).toBe(true);
    expect((await list(member.cookie))[0]?.lastUsedAt).toBe(later);
  });

  it("records nothing for a ticket that is looked at, denied or spent twice", async () => {
    const member = await createUser("Gil");
    const ticket = await ticketFor(member.cookie);
    const connection = { id: crypto.randomUUID(), clientName: "Claude" };
    await service().signIn(ticket, REQUEST, false, connection);
    await service().signIn(ticket, REQUEST, true);
    expect(await service().signIn(ticket, REQUEST, true, connection)).toBeNull();
    expect(await list(member.cookie)).toEqual([]);
    expect(await service().userActive(member.id, connection)).toBe(false);
  });

  it("is ended by Disconnect at once, and by nobody else", async () => {
    const [member, other] = [await createUser("Hal"), await createUser("Ida")];
    const { connection } = await connect(member.cookie);
    const { connection: second } = await connect(member.cookie, "ChatGPT");
    expect((await disconnect(connection.id, other.cookie)).status).toBe(404);
    expect(await service().userActive(other.id, connection)).toBe(false);
    expect(await service().userActive(member.id, connection)).toBe(true);

    const answer = await disconnect(connection.id, member.cookie);
    expect(answer.status).toBe(200);
    expect(AssistantConnections.parse(await answer.json()).connections.map((c) => c.id)).toEqual([
      second.id,
    ]);
    expect(await service().userActive(member.id, connection)).toBe(false);
    expect(await service().connectionEnded(member.id, connection.id)).toBe(true);
    expect(await service().userActive(member.id, second)).toBe(true);
    expect(await service().connectionEnded(member.id, second.id)).toBe(false);
    expect((await disconnect(connection.id, member.cookie)).status).toBe(404);
  });

  it("tells the account's address, without the name the assistant gave itself", async () => {
    const member = await createUser("Jo");
    const to = `jo-${newId().toLowerCase()}@example.test`;
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(to, Date.now(), member.id)
      .run();
    await connect(member.cookie, "Visit evil.example");
    await Promise.all(waiting);
    await settleBackground();
    expect(mailTo(to)?.subject).toBe("An assistant was connected to your Ink & Wit account");
    expect(mailTo(to)?.text).not.toContain("evil.example");
  });

  it("takes up a grant from before they were recorded, once, until it is ended", async () => {
    const member = await createUser("Kit");
    const before = { id: crypto.randomUUID(), clientName: "Claude", before: true as const };
    const at = Date.now();
    expect(await connectionOpen(env.DB, member.id, before, TAKEN_UP_UNTIL)).toBe(false);
    expect(await connectionOpen(env.DB, member.id, before, TAKEN_UP_UNTIL - 1)).toBe(true);
    expect((await list(member.cookie)).map((c) => c.name)).toEqual(["Claude"]);
    expect(await disconnectAssistant(env.DB, member.id, before.id, at)).toBe(true);
    expect(await connectionOpen(env.DB, member.id, before, TAKEN_UP_UNTIL - 1)).toBe(false);

    // One that had not called yet when the account ended everything is not taken up afterwards.
    await env.DB.batch(endWhatWasOpened(env.DB, member.id, at, { sql: "1 = 1", binds: [] }));
    const silent = { ...before, id: crypto.randomUUID() };
    expect(await connectionOpen(env.DB, member.id, silent, TAKEN_UP_UNTIL - 1)).toBe(false);
    expect(await list(member.cookie)).toEqual([]);
    // Nor does that stand in the way of connecting again.
    const { connection } = await connect(member.cookie);
    expect(await service().userActive(member.id, connection)).toBe(true);
  });

  it("leaves a paused account's grants waiting, also one from before that never called", async () => {
    const member = await createUser("Lou");
    const { connection } = await connect(member.cookie);
    const before = { id: crypto.randomUUID(), clientName: "ChatGPT", before: true as const };
    const pause = (at: number | null) =>
      env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?").bind(at, member.id).run();
    await pause(Date.now());
    for (const one of [connection, before]) {
      expect(await service().userActive(member.id, one)).toBe(false);
      expect(await service().connectionEnded(member.id, one.id)).toBe(false);
    }
    await pause(null);
    for (const one of [connection, before])
      expect(await service().userActive(member.id, one)).toBe(true);
  });

  // That the web app's own session alone sees them is in isolation.test.ts (`WEB_APP_ONLY`).
  it("has a name that fits a line, whatever the assistant called itself", () => {
    expect(shownName(` a\n\u202Eb ${"x".repeat(200)}`)).toBe(`a b ${"x".repeat(76)}`);
    expect(shownName("\u200B ")).toBe("An assistant");
  });
});
