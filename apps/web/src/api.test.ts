import { describe, expect, it, vi } from "vitest";
import { ApiError, createApi, serverSentEvents } from "./api";

describe("api client", () => {
  it("sends the session cookie and runs the passkey ceremony", async () => {
    const calls: Request[] = [];
    const fetchImpl = vi.fn(async (request: Request) => {
      calls.push(request);
      const path = new URL(request.url).pathname;
      if (path === "/auth/sign-in/options")
        return Response.json({ challengeId: "c1", options: { challenge: "abc" } });
      return Response.json({ id: "u1", name: "David" });
    });
    const startAuthentication = vi.fn(async () => ({ id: "cred" }) as never);
    const api = createApi(
      "https://api.test",
      { startRegistration: vi.fn(), startAuthentication },
      fetchImpl,
    );
    expect(await api.signIn()).toEqual({ id: "u1", name: "David", admin: false });
    expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: "abc" } });
    expect(calls.map((request) => request.url)).toEqual([
      "https://api.test/auth/sign-in/options",
      "https://api.test/auth/sign-in/verify",
    ]);
    expect(calls.every((request) => request.credentials === "include")).toBe(true);
    expect(await calls[1]?.json()).toEqual({
      challengeId: "c1",
      response: { id: "cred" },
    });

    // Before the admin portal, both steps ask the passkey to check who is using it.
    calls.length = 0;
    await api.signIn({ verifyUser: true });
    expect(calls.map((request) => request.url)).toEqual([
      "https://api.test/auth/sign-in/options?verify=user",
      "https://api.test/auth/sign-in/verify?verify=user",
    ]);

    // A member who deleted their account keeps it by saying so with the sign-in.
    calls.length = 0;
    await api.signIn({ keepAccount: true });
    expect(calls.map((request) => request.url)).toEqual([
      "https://api.test/auth/sign-in/options?keep=account",
      "https://api.test/auth/sign-in/verify?keep=account",
    ]);
  });

  it("deletes the member's own account by its typed name", async () => {
    const calls: Request[] = [];
    const api = createApi("https://api.test", undefined, async (request) => {
      calls.push(request.clone());
      return Response.json({ removalAt: 1_800_000_000_000 });
    });
    expect(await api.leave("Ada")).toEqual({ removalAt: 1_800_000_000_000 });
    expect(calls.map((request) => `${request.method} ${request.url}`)).toEqual([
      "POST https://api.test/membership/leave",
    ]);
    expect(await calls[0]?.json()).toEqual({ name: "Ada" });
  });

  it("treats 401 from /me as signed out and surfaces other errors", async () => {
    const signedOut = createApi("https://api.test", undefined, async () =>
      Response.json({ error: "sign in first" }, { status: 401 }),
    );
    expect(await signedOut.me()).toBeNull();
    const broken = createApi("https://api.test", undefined, async () =>
      Response.json({ error: "boom" }, { status: 500 }),
    );
    await expect(broken.listItems()).rejects.toEqual(new ApiError(500, "boom"));
  });

  it("hands the reader what was asked for ahead, once, and drops it after a change", async () => {
    const asked: string[] = [];
    const api = createApi("https://api.test", undefined, async (request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ highlights: [], notes: [] });
    });
    api.prefetchItem?.("i1");
    api.prefetchItem?.("i1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual(["GET /items/i1", "GET /items/i1/content", "GET /items/i1/highlights"]);
    expect(await api.listHighlights("i1")).toEqual({ highlights: [], notes: [] });
    expect(asked).toHaveLength(3);
    await api.listHighlights("i1");
    expect(asked).toHaveLength(4);

    api.prefetchItem?.("i2");
    await api.deleteHighlight("h1");
    await api.listHighlights("i2");
    expect(asked.slice(-2)).toEqual(["DELETE /highlights/h1", "GET /items/i2/highlights"]);
  });

  it("keeps what was asked for ahead when the reader says it opened the item", async () => {
    const asked: string[] = [];
    const api = createApi("https://api.test", undefined, async (request) => {
      asked.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ highlights: [], notes: [], shelf: "reading", resurfaced: false });
    });
    api.prefetchItem?.("i1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The reader's order on opening (ItemPage): content, opened, then the item and highlights.
    const content = api.getContent("i1");
    const opening = api.opened("i1");
    // The stand-in answers are not valid items: only which requests went out matters here.
    await Promise.allSettled([content, opening, api.getItem("i1"), api.listHighlights("i1")]);
    expect(asked).toEqual([
      "GET /items/i1",
      "GET /items/i1/content",
      "GET /items/i1/highlights",
      "POST /items/i1/opened",
    ]);
  });
});

describe("server-sent events (#275)", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  /** A stream that sends `chunks` and then waits, with a spy on its cancel. */
  function stream(chunks: string[], end = false) {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encode(chunk));
        if (end) controller.close();
      },
      cancel,
    });
    return { body, cancel };
  }

  it("cancels the stream when the signal aborts during a read", async () => {
    const { body, cancel } = stream(["data: one\n\n"]);
    const controller = new AbortController();
    const seen: string[] = [];
    const reading = (async () => {
      for await (const data of serverSentEvents(body, controller.signal)) seen.push(data);
    })();
    // The stream has nothing more to send: the read waits until the abort.
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await reading;
    expect(seen).toEqual(["one"]);
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);
  });

  it("cancels the stream when the reader leaves early, and lets go when it ends", async () => {
    const early = stream(["data: one\n\ndata: two\n\n"]);
    for await (const data of serverSentEvents(early.body)) if (data === "one") break;
    expect(early.cancel).toHaveBeenCalled();
    expect(early.body.locked).toBe(false);

    const ended = stream(["data: one\n\n"], true);
    const all: string[] = [];
    for await (const data of serverSentEvents(ended.body)) all.push(data);
    expect(all).toEqual(["one"]);
    expect(ended.body.locked).toBe(false);
  });

  it("stops following an answer when the page leaves, without reading the conversation", async () => {
    const paths: string[] = [];
    const cancel = vi.fn();
    const fetchImpl = vi.fn(async (request: Request) => {
      paths.push(new URL(request.url).pathname);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encode("data: {}\n\n"));
        },
        cancel,
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    });
    const api = createApi("https://api.test", undefined, fetchImpl);
    const leaving = new AbortController();
    const followed = api.followAnswer("m1", () => {}, leaving.signal);
    setTimeout(() => leaving.abort(), 20);
    await expect(followed).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalled();
    expect(paths).toEqual(["/chat/m1/stream"]);
  });
});
