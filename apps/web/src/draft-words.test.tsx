import type { CreateDraft, Draft, DraftUpdate } from "@library/schema";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { discardKeptDrafts, keptDrafts, sendKeptDrafts, useKeptDrafts } from "./draft-words";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";
import { DraftPage } from "./WritingDesk";

const AT = Date.UTC(2027, 0, 1, 9);
/** The pages are drawn without the shell, so nobody is named. */
const ME = "";

/** The Library as the API is (decision 1115): versions, 409 on another one, keys made once. */
function library() {
  const drafts = new Map<string, Draft>();
  const keys = new Map<string, string>();
  let clock = AT;
  const first: Draft = {
    id: "d1",
    pitchId: null,
    format: "linkedin",
    topic: "Queues",
    title: "Bounded queues",
    body: "As it was.",
    citations: [],
    publishedAt: null,
    publishedUrl: null,
    createdAt: AT,
    updatedAt: AT,
  };
  drafts.set("d1", first);
  const get = (id: string) => {
    const found = drafts.get(id);
    if (!found) throw new ApiError(404, "This is not here.");
    return found;
  };
  const write = (id: string, change: Partial<Draft>) => {
    const next = { ...get(id), ...change, updatedAt: ++clock };
    drafts.set(id, next);
    return next;
  };
  const api = emptyApi();
  api.draft = vi.fn(async (id: string) => get(id));
  api.updateDraft = vi.fn(async (id: string, { basedOn, ...change }: DraftUpdate) => {
    if (basedOn !== undefined && get(id).updatedAt !== basedOn) throw new ApiError(409, "changed");
    return write(id, change as Partial<Draft>);
  });
  api.createDraft = vi.fn(async (draft: CreateDraft, key?: string) => {
    const made = key ? keys.get(key) : undefined;
    if (made) return get(made);
    const id = `d${drafts.size + 1}`;
    if (key) keys.set(key, id);
    drafts.set(id, { ...first, ...draft, topic: draft.topic ?? "", id, updatedAt: ++clock });
    return get(id);
  });
  return { api, drafts, write, body: (id = "d1") => drafts.get(id)?.body };
}

const offline = () => new ApiError(503, "You are offline. This needs the network.");
const open = (api: ReturnType<typeof emptyApi>, onMoved?: (id: string) => void) =>
  render(
    <>
      <DraftPage api={api} draftId="d1" {...(onMoved ? { onMoved } : {})} />
      <Notices />
    </>,
  );
const editor = async () =>
  (await screen.findByRole("textbox", { name: "Draft" })) as HTMLTextAreaElement;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const mark = () => document.querySelector(".save-mark")?.textContent;

afterEach(async () => {
  cleanup();
  await settle();
  clearNotices();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the words of a draft (#934, decision 1540)", () => {
  it("are saved by themselves when typing stops, and the page says so", async () => {
    const { api, body } = library();
    open(api);
    type(await editor(), "As it is now.");
    expect(mark()).toBe("Saving…");
    await waitFor(() => expect(body()).toBe("As it is now."));
    await waitFor(() => expect(mark()).toBe("Saved"));
    expect(keptDrafts(ME)).toEqual([]);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("are saved when the page is left, and as it is closed", async () => {
    const { api, body } = library();
    const { unmount } = open(api);
    type(await editor(), "Typed, then a link.");
    unmount();
    await waitFor(() => expect(body()).toBe("Typed, then a link."));

    open(api);
    type(await editor(), "Typed, then closed.");
    // In the browser from the first key, whatever becomes of the request.
    expect(keptDrafts(ME)[0]?.words.body).toBe("Typed, then closed.");
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(body()).toBe("Typed, then closed."));
    await waitFor(() => expect(keptDrafts(ME)).toEqual([]));
  });

  it("stay in the field when they are typed while a save is on its way, and go with the next", async () => {
    const { api, body } = library();
    const update = api.updateDraft;
    let answer = () => {};
    api.updateDraft = vi.fn(async (id, change) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return update(id, change);
    });
    open(api);
    const field = await editor();
    type(field, "One.");
    fireEvent.blur(field);
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalledTimes(1));
    type(field, "One. Two.");
    await act(async () => answer());
    await waitFor(() => expect(body()).toBe("One."));
    expect(field.value).toBe("One. Two.");
    fireEvent.blur(field);
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalledTimes(2));
    await act(async () => answer());
    await waitFor(() => expect(body()).toBe("One. Two."));
    expect(field.value).toBe("One. Two.");
  });

  it("become a draft of their own when another page wrote meanwhile", async () => {
    const { api, drafts, write, body } = library();
    const moved = vi.fn();
    open(api, moved);
    const field = await editor();
    write("d1", { body: "From the phone." });
    type(field, "From the web.");
    fireEvent.blur(field);
    await waitFor(() => expect(moved).toHaveBeenCalledWith("d2"));
    expect(body("d1")).toBe("From the phone.");
    expect(body("d2")).toBe("From the web.");
    expect(
      await screen.findByText(
        "“Bounded queues” was changed elsewhere. What you wrote here is now a draft of its own.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the other one" }).getAttribute("href")).toBe(
      "/desk/drafts/d1",
    );
    // The page goes on with the draft of its own.
    type(field, "From the web, and on.");
    fireEvent.blur(field);
    await waitFor(() => expect(body("d2")).toBe("From the web, and on."));
    expect(drafts.size).toBe(2);
    expect(body("d1")).toBe("From the phone.");
  });

  it("become a draft of their own when it was deleted meanwhile", async () => {
    const { api, drafts, body } = library();
    open(api);
    const field = await editor();
    drafts.delete("d1");
    type(field, "Still wanted.");
    fireEvent.blur(field);
    await screen.findByText(/was deleted elsewhere/);
    expect([...drafts.values()].map((d) => d.body)).toEqual(["Still wanted."]);
    expect(body("d1")).toBe("Still wanted.");
  });

  it("make no second draft when it was only marked published elsewhere, or an answer was lost", async () => {
    const { api, drafts, write, body } = library();
    open(api);
    const field = await editor();
    write("d1", { publishedAt: AT, publishedUrl: "https://x.com/1" });
    type(field, "One.");
    fireEvent.blur(field);
    await waitFor(() => expect(body()).toBe("One."));

    // Saved, and the answer never came; then a try that never arrived.
    const update = api.updateDraft;
    api.updateDraft = vi
      .fn((...args: Parameters<typeof update>) => update(...args))
      .mockImplementationOnce(async (id, change) => {
        await update(id, change);
        throw offline();
      })
      .mockRejectedValueOnce(offline());
    type(field, "One. Two.");
    fireEvent.blur(field);
    await screen.findByText(/What you wrote is kept on this device/);
    type(field, "One. Two. Three.");
    fireEvent.blur(field);
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalledTimes(2));
    await settle();
    type(field, "One. Two. Three. Four.");
    fireEvent.blur(field);
    await waitFor(() => expect(body()).toBe("One. Two. Three. Four."));
    expect(drafts.size).toBe(1);
  });

  it("make one draft of their own when its answer was lost", async () => {
    const { api, drafts, write, body } = library();
    const create = api.createDraft;
    api.createDraft = vi
      .fn((...args: Parameters<typeof create>) => create(...args))
      .mockImplementationOnce(async (draft, key) => {
        await create(draft, key);
        throw offline();
      });
    open(api);
    const field = await editor();
    write("d1", { body: "From the phone." });
    type(field, "From the web.");
    fireEvent.blur(field);
    await screen.findByText(/What you wrote is kept on this device/);
    type(field, "From the web, longer.");
    fireEvent.blur(field);
    await waitFor(() => expect(body("d2")).toBe("From the web, longer."));
    expect(drafts.size).toBe(2);
  });

  it("are there after a reload when their save failed, and are then saved", async () => {
    const { api, body } = library();
    const update = api.updateDraft;
    api.updateDraft = vi.fn(() => Promise.reject(offline()));
    const { unmount } = open(api);
    const field = await editor();
    type(field, "Written in a tunnel.");
    fireEvent.blur(field);
    await waitFor(() => expect(mark()).toBe("Not saved"));
    unmount();
    await settle();
    expect(body()).toBe("As it was.");

    api.updateDraft = update;
    open(api);
    expect((await editor()).value).toBe("Written in a tunnel.");
    await waitFor(() => expect(body()).toBe("Written in a tunnel."));
    await waitFor(() => expect(keptDrafts(ME)).toEqual([]));
  });

  it("go by themselves when the network is back, with the page open or left", async () => {
    const { api, body } = library();
    const update = api.updateDraft;
    const fail = () => Promise.reject(offline());
    api.updateDraft = vi.fn(fail);
    const { unmount } = open(api);
    const field = await editor();
    type(field, "One.");
    fireEvent.blur(field);
    await waitFor(() => expect(mark()).toBe("Not saved"));
    api.updateDraft = update;
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(body()).toBe("One."));

    api.updateDraft = vi.fn(fail);
    type(field, "One. Two.");
    unmount();
    await settle();
    api.updateDraft = update;
    // What is left is sent for its member, and goes when another one signs in.
    await sendKeptDrafts(api, ME);
    expect(body()).toBe("One. Two.");
    localStorage.setItem("draft-words.x", JSON.stringify({ page: "x", user: "other", at: 1 }));
    renderHook(() => useKeptDrafts(api, "someone"));
    expect(keptDrafts("other")).toEqual([]);
  });

  it("are left to the page that wrote them while it is open, and can be discarded", async () => {
    const { api } = library();
    api.updateDraft = vi.fn(() => Promise.reject(offline()));
    open(api);
    const field = await editor();
    type(field, "Mine.");
    fireEvent.blur(field);
    await waitFor(() => expect(mark()).toBe("Not saved"));
    await sendKeptDrafts(api, ME);
    expect(api.updateDraft).toHaveBeenCalledTimes(1);
    await sendKeptDrafts(api, ME, true);
    expect(api.updateDraft).toHaveBeenCalledTimes(2);
    expect(keptDrafts(ME)).toHaveLength(1);
    discardKeptDrafts(ME);
    expect(keptDrafts(ME)).toEqual([]);
  });

  it("go in the page's own order at sign-out, while a save of it is on its way", async () => {
    const { api, drafts, body } = library();
    const update = api.updateDraft;
    let arrive = () => {};
    // The first save is slow on its way: sent beside it, the next one would arrive first.
    api.updateDraft = vi.fn(async (id, change) => {
      if (change.body === "One.")
        await new Promise<void>((done) => {
          arrive = done;
        });
      return update(id, change);
    });
    open(api);
    const field = await editor();
    type(field, "One.");
    fireEvent.blur(field);
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalledTimes(1));
    type(field, "One. Two.");
    const sent = sendKeptDrafts(api, ME, true);
    await settle();
    arrive();
    await sent;
    await settle();
    expect(body()).toBe("One. Two.");
    expect(drafts.size).toBe(1);
    expect(keptDrafts(ME)).toEqual([]);
  });

  it("make the page ask before it is closed only where the browser keeps nothing", async () => {
    const { api } = library();
    api.updateDraft = vi.fn(() => Promise.reject(offline()));
    open(api);
    const field = await editor();
    const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    type(field, "Kept.");
    expect(asks()).toBe(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    type(field, "Not kept.");
    expect(asks()).toBe(true);
    fireEvent.blur(field);
    await screen.findByText(/Keep this page open until it is/);
  });

  it("keep the title the draft has while the field is empty", async () => {
    const { api, drafts, body } = library();
    open(api);
    const field = await editor();
    type(screen.getByLabelText("Title"), "");
    expect(screen.getByText(/the draft keeps the last one it had/)).toBeTruthy();
    type(field, "Words all the same.");
    fireEvent.blur(field);
    await waitFor(() => expect(body()).toBe("Words all the same."));
    expect(drafts.get("d1")?.title).toBe("Bounded queues");
    await waitFor(() => expect(mark()).toBe("Saved"));
  });

  it("keep each source's number while its sentence is cut and pasted elsewhere", async () => {
    const { api, write, body } = library();
    const cite = (id: string) => ({
      type: "highlight" as const,
      id,
      itemId: "i1",
      title: `Item ${id}`,
      url: "https://example.com",
      quote: `Quote ${id}`,
      note: null,
      owner: false,
      publishable: true,
    });
    write("d1", {
      body: "A [highlight:h1]. B [highlight:h2].",
      citations: [cite("h1"), cite("h2")],
    });
    const update = api.updateDraft;
    api.updateDraft = vi.fn(async (id, change) => {
      const next = await update(id, change);
      const cited = [...next.body.matchAll(/highlight:(h\d)/g)].map((m) => cite(m[1] as string));
      return write(id, { citations: cited, updatedAt: next.updatedAt });
    });
    open(api);
    const field = await editor();
    expect(field.value).toBe("A [source\u00a01]. B [source\u00a02].");
    type(field, "B [source\u00a02].");
    fireEvent.blur(field);
    await waitFor(() => expect(body()).toBe("B [highlight:h2]."));
    await waitFor(() => expect(mark()).toBe("Saved"));
    expect(field.value).toBe("B [source\u00a02].");
    type(field, "B [source\u00a02]. A [source\u00a01].");
    fireEvent.blur(field);
    await waitFor(() => expect(body()).toBe("B [highlight:h2]. A [highlight:h1]."));
  });
});
