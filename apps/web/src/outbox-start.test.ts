import type { Note } from "@library/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import type { Change } from "./outbox";

const note = { id: "waiting-1", targetType: "page", targetId: "pg1", body: "Made offline" } as Note;

vi.mock("./outbox", async (original) => ({
  ...(await original<typeof import("./outbox")>()),
  waiting: async (user: string) =>
    user === "u1" ? [{ kind: "note", subject: "pg1", shown: note } as Change] : [],
}));

describe("a page read before the shell said who is signed in", () => {
  // Who is signed in is kept by the module.
  beforeEach(() => vi.resetModules());
  const read = async (me: unknown) => {
    const { withOutbox } = await import("./outbox-api");
    const inner = { me: async () => me, page: async () => ({ id: "pg1", notes: [] }) };
    const api = withOutbox(inner as unknown as Api, { api: "http://api.test", send: fetch });
    return (await api.page("pg1")).notes.map((n) => n.body);
  };

  it("is drawn with the member's waiting changes all the same (#958)", async () => {
    expect(await read({ id: "u1" })).toEqual(["Made offline"]);
  });

  it("shows nothing of another member's, nor of anybody's when no one is signed in", async () => {
    expect(await read({ id: "u2" })).toEqual([]);
    expect(await read(null)).toEqual([]);
  });
});
