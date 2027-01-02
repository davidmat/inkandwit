/**
 * The Writing desk after the web app's review: a draft that arrives moves nobody who left (#935),
 * a draft can be deleted from its page (#936), and Copy writes the clipboard within the press (#938).
 */
import type { Draft, DraftUpdate, Pitch } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Api, ApiError } from "./api";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";
import { DraftPage, WritingDeskPage } from "./WritingDesk";

afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.clear();
});

const AT = Date.UTC(2027, 0, 1, 9);

const pitch = (over: Partial<Pitch> = {}): Pitch => ({
  id: "p1",
  angle: "Bounds are a kindness.",
  whyNow: "You highlighted it this week.",
  format: "linkedin",
  topic: "Queues",
  claims: [],
  support: [],
  state: "ready",
  verdicts: [],
  checkedAt: AT,
  withheldReason: null,
  draftId: null,
  createdAt: AT,
  ...over,
});

const draft = (over: Partial<Draft> = {}): Draft => ({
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
  ...over,
});

/** A promise settled by the test. */
function later<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("a starter draft (#935)", () => {
  const desk = (id: string) => {
    const written = later<Draft>();
    const api: Api = {
      ...emptyApi(),
      pitches: vi.fn(async () => ({ pitches: [pitch({ id })] })),
      drafts: vi.fn(async () => ({ drafts: [] })),
      requestDraft: vi.fn(() => written.promise),
    };
    return { api, written, go: vi.fn() };
  };
  const ask = async () =>
    fireEvent.click(await screen.findByRole("button", { name: "Write a starter draft" }));

  it("moves nobody who left the Desk, and a notice leads to it", async () => {
    const { api, written, go } = desk("left");
    const view = render(<WritingDeskPage api={api} go={go} />);
    await ask();
    view.unmount();
    render(<Notices />);
    await act(async () => written.resolve(draft()));
    expect(go).not.toHaveBeenCalled();
    expect(await screen.findByText("Your starter draft is ready.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe(
      "/desk/drafts/d1",
    );
  });

  it("is still being written when the Desk is opened again, and asked for once", async () => {
    const { api, written, go } = desk("again");
    const view = render(<WritingDeskPage api={api} go={go} />);
    await ask();
    view.unmount();
    render(<WritingDeskPage api={api} go={go} />);
    const busy = await screen.findByRole("button", { name: "Writing a starter draft…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await act(async () => written.resolve(draft()));
    expect(go).toHaveBeenCalledWith("/desk/drafts/d1");
    expect(api.requestDraft).toHaveBeenCalledTimes(1);
  });

  it("says on the card why it was not written, and can be asked for again", async () => {
    const { api, written, go } = desk("fails");
    render(<WritingDeskPage api={api} go={go} />);
    await ask();
    await act(async () => written.reject(new Error("The Publicist could not write it.")));
    expect(screen.getByRole("alert").textContent).toBe("The Publicist could not write it.");
    expect(screen.getByRole("button", { name: "Write a starter draft" })).toBeTruthy();
  });

  it("opens a draft made by hand once, and only while its dialog is open", async () => {
    const made = later<Draft>();
    const createDraft = vi.fn(() => made.promise);
    const go = vi.fn();
    render(
      <>
        <WritingDeskPage api={{ ...emptyApi(), createDraft }} go={go} />
        <Notices />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "New draft…" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Queues" } });
    const form = screen.getByRole("form", { name: "New draft" });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(createDraft).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await act(async () => made.resolve(draft({ id: "d7" })));
    expect(go).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe(
      "/desk/drafts/d7",
    );
  });
});

describe("deleting a draft (#936)", () => {
  const open = (over: Partial<Api> = {}) => {
    const api: Api = {
      ...emptyApi(),
      draft: vi.fn(async () => draft()),
      updateDraft: vi.fn(async (_id: string, { basedOn: _, ...change }: DraftUpdate) =>
        draft({ ...(change as Partial<Draft>), updatedAt: AT + 1 }),
      ),
      deleteDraft: vi.fn(async () => {}),
      ...over,
    };
    const go = vi.fn();
    const view = render(
      <>
        <DraftPage api={api} draftId="d1" go={go} />
        <Notices />
      </>,
    );
    return { api, go, view };
  };
  const choose = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "More for this draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete draft…" }));
    return within(screen.getByRole("dialog", { name: "Delete this draft?" }));
  };

  it("asks first, then goes to the Desk and says so; unsent words make no new draft", async () => {
    const { api, go, view } = open();
    fireEvent.change(await screen.findByRole("textbox", { name: "Draft" }), {
      target: { value: "One more word" },
    });
    expect(localStorage.length).toBe(1);
    const dialog = await choose();
    expect(api.deleteDraft).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/desk"));
    expect(api.deleteDraft).toHaveBeenCalledWith("d1");
    expect(screen.getByText("Draft deleted.")).toBeTruthy();
    await act(async () => view.unmount());
    expect(api.updateDraft).not.toHaveBeenCalled();
    expect(api.createDraft).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it("waits for a save that is on its way", async () => {
    const saved = later<Draft>();
    const { api } = open({ updateDraft: vi.fn(() => saved.promise) });
    const field = await screen.findByRole("textbox", { name: "Draft" });
    fireEvent.change(field, { target: { value: "One more word" } });
    fireEvent.blur(field);
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalled());
    const dialog = await choose();
    fireEvent.click(dialog.getByRole("button", { name: "Delete draft" }));
    await act(async () => {});
    expect(api.deleteDraft).not.toHaveBeenCalled();
    await act(async () => saved.resolve(draft({ body: "One more word", updatedAt: AT + 1 })));
    await waitFor(() => expect(api.deleteDraft).toHaveBeenCalledWith("d1"));
  });

  it("keeps the draft and its words when it is refused, and takes one already gone as done", async () => {
    const refused = vi.fn(async () => {
      throw new ApiError(503, "You are offline.");
    });
    const first = open({ deleteDraft: refused });
    fireEvent.change(await screen.findByRole("textbox", { name: "Draft" }), {
      target: { value: "One more word" },
    });
    const dialog = await choose();
    fireEvent.click(dialog.getByRole("button", { name: "Delete draft" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("You are offline.");
    expect(first.go).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Keep it" }));
    fireEvent.blur(screen.getByRole("textbox", { name: "Draft" }));
    await waitFor(() =>
      expect(first.api.updateDraft).toHaveBeenCalledWith(
        "d1",
        expect.objectContaining({ body: "One more word" }),
      ),
    );
    first.view.unmount();

    const gone = open({
      deleteDraft: vi.fn(async () => {
        throw new ApiError(404, "This is not here.");
      }),
    });
    fireEvent.click((await choose()).getByRole("button", { name: "Delete draft" }));
    await waitFor(() => expect(gone.go).toHaveBeenCalledWith("/desk"));
  });
});

describe("Copy (#938)", () => {
  it("writes what the editor shows before any request is answered, then saves", async () => {
    const order: string[] = [];
    const writeText = vi.fn(async () => void order.push("clipboard"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const api: Api = {
      ...emptyApi(),
      draft: vi.fn(async () => draft()),
      updateDraft: vi.fn(async () => {
        order.push("save");
        return draft({ body: "Newer words.", updatedAt: AT + 1 });
      }),
    };
    render(
      <>
        <DraftPage api={api} draftId="d1" />
        <Notices />
      </>,
    );
    fireEvent.change(await screen.findByRole("textbox", { name: "Draft" }), {
      target: { value: "Newer words." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(api.updateDraft).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith("Newer words.");
    expect(order).toEqual(["clipboard", "save"]);
    expect(await screen.findByText("Copied. Paste it where you publish.")).toBeTruthy();
    // The count under the field is no live region: it would be read at every pause in typing.
    expect(screen.getByText("12 characters").closest("[aria-live],[role=status]")).toBeNull();
  });

  it("lists the source of a mark that was cut and pasted back before the draft was saved", async () => {
    const citation: Draft["citations"][number] = {
      type: "highlight",
      id: "h1",
      itemId: "i1",
      title: "On queues",
      url: "https://e.example/q",
      quote: "Bound them",
      note: null,
      owner: false,
      publishable: true,
    };
    const cited = draft({ format: "article", body: "A. [highlight:h1]", citations: [citation] });
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const api: Api = {
      ...emptyApi(),
      draft: vi.fn(async () => cited),
      // What was saved between the cut and the paste cites nothing.
      updateDraft: vi.fn(async () => ({ ...cited, body: "A.", citations: [], updatedAt: AT + 1 })),
    };
    render(<DraftPage api={api} draftId="d1" />);
    const field = (await screen.findByRole("textbox", { name: "Draft" })) as HTMLTextAreaElement;
    const whole = field.value;
    fireEvent.change(field, { target: { value: "A." } });
    fireEvent.blur(field);
    await screen.findByText("This draft cites nothing from your library.");
    fireEvent.change(field, { target: { value: whole } });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]?.[0]).toContain("[1] On queues: https://e.example/q");
  });
});
