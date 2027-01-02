import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, OFFLINE_CHANGE } from "./api";
import { failureKind, NO_ANSWER, NOT_DONE, NOT_THERE, plainAnswer, UNREACHABLE } from "./failures";
import { OFFLINE_MESSAGE } from "./offline-rules";

const said = async (response: Response) =>
  ((await (await plainAnswer(response)).json()) as { error: string }).error;

afterEach(() => vi.unstubAllGlobals());

describe("an answer that failed, in plain words (decision 906)", () => {
  it("keeps the API's own sentence", async () => {
    const refused = Response.json({ error: "That address is already in use." }, { status: 409 });
    const answer = await plainAnswer(refused);
    expect(answer).toBe(refused);
    expect(await answer.json()).toEqual({ error: "That address is already in use." });
  });

  it("leaves an answer that worked alone", async () => {
    const fine = Response.json({ items: [] });
    expect(await plainAnswer(fine)).toBe(fine);
  });

  it("gives a crash's plain text, and a page from in front of the API, words of its own", async () => {
    expect(await said(new Response("Internal Server Error", { status: 500 }))).toBe(NO_ANSWER);
    expect(
      await said(
        new Response("<html><title>502 Bad Gateway</title></html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }),
      ),
    ).toBe(NO_ANSWER);
    expect(await said(new Response(null, { status: 503 }))).toBe(NO_ANSWER);
  });

  it("says a refusal that came without a reason", async () => {
    expect(await said(new Response("Forbidden", { status: 403 }))).toBe(NOT_DONE);
    // JSON, but with no sentence in it.
    expect(await said(Response.json({ success: false }, { status: 400 }))).toBe(NOT_DONE);
    // The API's words for a body it could not read are a program's (#939).
    const unread = Response.json({ error: "invalid request", issues: [] }, { status: 400 });
    expect(await said(unread)).toBe(NOT_DONE);
  });

  it("says that a thing is not there, for the API's bare words and for none", async () => {
    expect(await said(Response.json({ error: "not found" }, { status: 404 }))).toBe(NOT_THERE);
    expect(await said(Response.json({ error: "Not Found" }, { status: 404 }))).toBe(NOT_THERE);
    expect(await said(new Response("404 Not Found", { status: 404 }))).toBe(NOT_THERE);
    // A 404 that says more keeps what it says.
    const fuller = Response.json({ error: "the item has no file" }, { status: 404 });
    expect(await plainAnswer(fuller)).toBe(fuller);
  });

  it("keeps the status, so code that reads it still can", async () => {
    const answer = await plainAnswer(new Response("Internal Server Error", { status: 500 }));
    expect(answer.status).toBe(500);
    expect((await plainAnswer(Response.json({ error: "not found" }, { status: 404 }))).status).toBe(
      404,
    );
  });

  it("tells the kinds apart by their words", () => {
    expect(failureKind(OFFLINE_MESSAGE)).toBe("away");
    expect(failureKind(UNREACHABLE)).toBe("away");
    expect(failureKind(NOT_THERE)).toBe("gone");
    expect(failureKind(NO_ANSWER)).toBe("fault");
    expect(failureKind("That address is already in use.")).toBe("fault");
  });
});

describe("the app's calls, when they fail (decision 906)", () => {
  const api = (fetchImpl: (request: Request) => Promise<Response>) =>
    createApi("https://api.test", undefined, fetchImpl);

  it("never shows the client's own words for a crash", async () => {
    const crashed = api(async () => new Response("Internal Server Error", { status: 500 }));
    await expect(crashed.listItems()).rejects.toEqual(new ApiError(500, NO_ANSWER));
    // A change says the same.
    await expect(crashed.moveToShelf("a1", "done")).rejects.toEqual(new ApiError(500, NO_ANSWER));
  });

  it("says that an item is not there", async () => {
    const gone = api(async () => Response.json({ error: "not found" }, { status: 404 }));
    const failure = await gone.getItem("none").catch((e: unknown) => e);
    expect(failure).toEqual(new ApiError(404, NOT_THERE));
    expect((failure as ApiError).status).toBe(404);
  });

  it("never shows the browser's own words when a read got no answer", async () => {
    const lost = api(async () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(lost.listItems()).rejects.toEqual(new ApiError(503, UNREACHABLE));
    // Offline, with no service worker to say so, says what the worker would.
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    await expect(lost.listItems()).rejects.toEqual(new ApiError(503, OFFLINE_MESSAGE));
    // A change that cannot go out keeps its own sentence (decision 484).
    await expect(lost.moveToShelf("a1", "done")).rejects.toEqual(new ApiError(503, OFFLINE_CHANGE));
  });

  it("lets a read that was stopped stay stopped", async () => {
    const stopped = api(async () => Promise.reject(new DOMException("stopped", "AbortError")));
    await expect(stopped.listItems()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("says the same for a read that was asked for ahead of time", async () => {
    let calls = 0;
    const flaky = api(async () => {
      calls += 1;
      return new Response("Internal Server Error", { status: 500 });
    });
    flaky.prefetchItem?.("a1");
    await expect(flaky.getItem("a1")).rejects.toEqual(new ApiError(500, NO_ANSWER));
    // The reader took the answer asked for ahead: one request for the item, not two.
    expect(calls).toBe(3);
  });
});
