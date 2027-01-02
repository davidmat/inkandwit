/** How a call goes out and how its answer is read (#854 to #857, #860). */
import type { ClientError } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiError, createApi, OFFLINE_CHANGE } from "../api";
import { COLLECTIONS_CHANGED } from "../events";
import {
  failureKind,
  KEPT_TOO_OLD,
  NO_PASSKEYS,
  PASSKEY_FAILED,
  PASSKEY_HERE_ALREADY,
  PASSKEY_NOT_USED,
  SIGNED_OUT,
  TOO_OLD,
  UNREACHABLE,
} from "../failures";
import { FIRST_PAGE } from "../first-reads";
import { PAGE_SIZE } from "../library-list";
import { watchErrors } from "../report";
import { onSessionEnded } from "../session-end";
import { makeItem } from "../testing";

const SHELVES = { reading: 1, reference: 0, stacks: 0, done: 0, all: 1, deleted: 0 };
const row = (id: string, type = "article") => ({
  ...makeItem({ id, title: "A private title" }),
  type,
});

const asked: string[] = [];
const answering = (answer: (path: string, request: Request) => Response | Promise<Response>) =>
  createApi("https://api.test", undefined, async (request) => {
    const url = new URL(request.url);
    asked.push(`${request.method} ${url.pathname}${url.search}`);
    return answer(url.pathname, request);
  });

const reported: ClientError[] = [];
beforeEach(() => {
  asked.length = 0;
  reported.length = 0;
  watchErrors(
    async (error) => void reported.push(error),
    () => "/",
    { addEventListener: () => {} } as never,
  );
});
afterEach(() => vi.unstubAllGlobals());

const failed = (call: Promise<unknown>) =>
  call.then(
    () => {
      throw new Error("it did not fail");
    },
    (e: ApiError) => e.message,
  );

describe("an answer this version cannot read", () => {
  it("is a sentence with its own kind, and is counted once without a word of the library", async () => {
    const api = answering(() => Response.json(row("i1", "hologram")));
    expect(await failed(api.getItem("i1"))).toBe(TOO_OLD);
    expect(await failed(api.getItem("i1"))).toBe(TOO_OLD);
    expect(failureKind(TOO_OLD)).toBe("old");
    expect(reported).toEqual([{ kind: "UnparsedGetItemType", place: "/", frame: "" }]);
  });

  it("leaves one row out of a list and shows the others", async () => {
    const api = answering(() =>
      Response.json({ items: [row("i1"), row("i2", "hologram"), row("i3")], next: null }),
    );
    expect((await api.listItems()).items.map((item) => item.id)).toEqual(["i1", "i3"]);
    expect(reported.map((e) => e.kind)).toEqual(["UnparsedListItemsItemsType"]);
  });

  it("never turns a list it cannot read at all into an empty one", async () => {
    const api = answering(() => Response.json({ items: [row("i1", "hologram")], next: null }));
    expect(await failed(api.listItems())).toBe(TOO_OLD);
  });

  it("is a copy from before an update when the device is offline", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const api = answering(() => Response.json({ id: "i1" }));
    expect(await failed(api.getItem("i1"))).toBe(KEPT_TOO_OLD);
    expect(reported).toEqual([]);
  });
});

describe("a call that got no answer", () => {
  it("says that the device is offline only when it is", async () => {
    const api = answering(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await failed(api.deleteItem("i1"))).toBe(UNREACHABLE);
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    expect(await failed(api.deleteItem("i1"))).toBe(OFFLINE_CHANGE);
  });

  it("says that the member was signed out where no shell asks them to sign in", async () => {
    const api = answering(() => Response.json({ error: "sign in first" }, { status: 401 }));
    expect(await failed(api.listItems())).toBe(SIGNED_OUT);
    expect(await failed(api.googleStart({ purpose: "check" }))).toBe(SIGNED_OUT);
    expect(await api.me()).toBeNull();
  });
});

describe("the same read asked twice", () => {
  it("goes out once while it is on its way, and again after a change", async () => {
    let answer: (response: Response) => void = () => {};
    const api = answering((path) =>
      path === "/shelves" && asked.length === 1
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : path === "/shelves"
          ? Response.json(SHELVES)
          : new Response(null, { status: 204 }),
    );
    const both = Promise.all([api.shelves(), api.shelves()]);
    await vi.waitFor(() => expect(asked).toEqual(["GET /shelves"]));
    // A change goes out meanwhile: what is asked from now on must not be the answer from before.
    await api.deleteItem("i1");
    await api.shelves();
    expect(asked).toEqual(["GET /shelves", "DELETE /items/i1", "GET /shelves"]);
    answer(Response.json(SHELVES));
    expect(await both).toEqual([SHELVES, SHELVES]);
    await api.shelves();
    expect(asked).toHaveLength(4);
  });

  it("tells the sidebar that a Collection was used, and not that an item was moved", async () => {
    const heard = vi.fn();
    window.addEventListener(COLLECTIONS_CHANGED, heard);
    const api = answering(() => new Response(null, { status: 204 }));
    await api.deleteItem("i1");
    expect(heard).not.toHaveBeenCalled();
    await api.addToCollection("c1", "i1");
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(COLLECTIONS_CHANGED, heard);
  });
});

describe("the start of the app", () => {
  it("asks for the account and the first screen together, and hands both what they ask", async () => {
    // The Library's own page size: what is asked ahead must be what the page will ask.
    expect(FIRST_PAGE).toBe(PAGE_SIZE);
    const api = answering((path) =>
      path === "/me"
        ? Response.json({ id: "u1", name: "Dana", admin: false })
        : path === "/shelves"
          ? Response.json(SHELVES)
          : path === "/up-next"
            ? Response.json({ entries: [] })
            : Response.json({ items: [], next: null }),
    );
    api.start?.("/", "");
    const all = ["GET /me", "GET /items?limit=50&shelf=reading", "GET /shelves", "GET /up-next"];
    await vi.waitFor(() => expect(asked).toEqual(all));
    await api.me();
    await api.listItems({ limit: PAGE_SIZE, shelf: "reading" });
    await api.upNext();
    // The shell and the Library both want the counts.
    await api.shelves();
    await api.shelves();
    expect(asked).toEqual(all);
  });

  it("asks anew once the member is signed in again, not the start's own refusal", async () => {
    let signedIn = false;
    const api = answering(() =>
      signedIn ? Response.json(SHELVES) : Response.json({ error: "sign in" }, { status: 401 }),
    );
    api.start?.("/", "");
    // Signed in again in another tab, so nothing this page sent says so.
    const stop = onSessionEnded(async () => {
      signedIn = true;
      return true;
    });
    try {
      expect(await api.shelves()).toEqual(SHELVES);
    } finally {
      stop();
    }
  });

  it("sends a file once more after signing in again, and never copies it", async () => {
    const clone = vi.spyOn(Request.prototype, "clone");
    const bodies: string[] = [];
    const api = answering(async (_, request) => {
      bodies.push(`${request.headers.get("content-type")} ${await request.text()}`);
      return bodies.length > 1
        ? Response.json({ id: "a1", type: "pdf", status: "queued" })
        : Response.json({ error: "sign in" }, { status: 401 });
    });
    const stop = onSessionEnded(async () => true);
    try {
      const file = new File(["%PDF"], "paper.pdf", { type: "application/pdf" });
      expect((await api.upload(file)).id).toBe("a1");
      expect(bodies).toEqual(["application/pdf %PDF", "application/pdf %PDF"]);
      expect(clone).not.toHaveBeenCalled();
    } finally {
      stop();
      clone.mockRestore();
    }
  });

  it("reads a file while it comes in, and any part of it (#1116)", async () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5]);
    const ranges: (string | null)[] = [];
    let isKept = false;
    const api = answering((_, request) => {
      const range = request.headers.get("range");
      ranges.push(range);
      const [, from, to] = /(\d+)-(\d+)/.exec(range ?? "") ?? [];
      return range && !isKept
        ? new Response(bytes.slice(Number(from), Number(to) + 1), { status: 206 })
        : new Response(bytes, { headers: { "Content-Length": "6" } });
    });
    const file = await api.openFile("i1");
    expect(file.size).toBe(6);
    expect(await new Response(file.stream).bytes()).toEqual(bytes);
    expect(await file.part(2, 4)).toEqual(new Uint8Array([2, 3]));
    expect(ranges).toEqual([null, "bytes=2-3"]);
    // Without a connection the copy on the device is answered whole.
    isKept = true;
    expect(await file.part(3, 5)).toEqual(new Uint8Array([3, 4]));
    await expect(file.part(4, 9)).rejects.toThrow();
  });

  it("sends a text file as what its name says it is (decision 1885)", async () => {
    const types: (string | null)[] = [];
    const api = answering((_, request) => {
      types.push(request.headers.get("content-type"));
      return Response.json({ id: "a1", type: "article", status: "queued" });
    });
    for (const [name, type] of [
      ["notes.md", ""],
      ["NOTES.TXT", "text/plain"],
      ["book.epub", ""],
    ] as const)
      await api.upload(new File(["x"], name, { type }));
    expect(types).toEqual(["text/markdown", "text/plain", "application/epub+zip"]);
  });

  it("asks for an item's text where the app starts on one, and for nothing it cannot know", async () => {
    const api = answering(() => Response.json({}));
    api.start?.("/items/i1", "");
    api.start?.("/membership", "");
    await vi.waitFor(() =>
      expect(asked).toEqual([
        "GET /me",
        "GET /items/i1",
        "GET /items/i1/content",
        "GET /items/i1/highlights",
      ]),
    );
  });
});

describe("a passkey step that failed (#856)", () => {
  const named = (name: string) =>
    Object.assign(new Error("WebAuthn, see https://w3.org"), { name });
  const passkeys = (error: Error, supported = true) =>
    createApi(
      "https://api.test",
      {
        startRegistration: () => Promise.reject(error),
        startAuthentication: () => Promise.reject(error),
        supported: () => supported,
      },
      async () => Response.json({ challengeId: "c", options: {} }),
    );
  const steps = (api: ReturnType<typeof passkeys>) => [
    () => api.signIn(),
    () => api.signIn({ verifyUser: true }),
    () => api.register("token", "Dana"),
    () => api.addPasskey(),
  ];

  it("is said in the app's words, whichever step it was", async () => {
    for (const step of steps(passkeys(named("NotAllowedError"))))
      expect(await failed(step())).toBe(PASSKEY_NOT_USED);
    // Nothing went wrong, so it is not an alert.
    expect(failureKind(PASSKEY_NOT_USED)).toBe("away");
    expect(await failed(passkeys(named("InvalidStateError")).addPasskey())).toBe(
      PASSKEY_HERE_ALREADY,
    );
    expect(reported).toEqual([]);
    expect(await failed(passkeys(named("SecurityError")).signIn())).toBe(PASSKEY_FAILED);
    expect(reported.map((e) => e.kind)).toEqual(["SecurityError"]);
  });

  it("says that a browser has none", async () => {
    const api = passkeys(named("NotAllowedError"), false);
    expect(api.passkeysWork?.()).toBe(false);
    for (const step of steps(api)) expect(await failed(step())).toBe(NO_PASSKEYS);
  });
});
