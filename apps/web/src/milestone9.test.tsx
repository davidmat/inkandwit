import type { Draft, Membership, Pitch } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MembershipPage } from "./Membership";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";
import { DraftPage, WritingDeskPage } from "./WritingDesk";

afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.clear();
  vi.restoreAllMocks();
});

const AT = Date.UTC(2026, 11, 8, 9);

const source = {
  type: "highlight" as const,
  id: "h1",
  itemId: "i1",
  title: "Backpressure, explained",
  url: "https://blog.example/backpressure",
  quote: "A queue without a bound hides overload",
  note: "This is the outage we had in March.",
};

const pitch = (over: Partial<Pitch> = {}): Pitch => ({
  id: "p1",
  angle: "An unbounded queue is an outage you have not had yet.",
  whyNow: "Four highlights on backpressure this week.",
  format: "linkedin",
  topic: "Unbounded queues",
  claims: [{ text: "An unbounded queue hides overload.", sources: [source] }],
  support: [source, { ...source, type: "note", id: "n1" }],
  state: "ready",
  verdicts: [{ claim: 1, supported: true, reason: "The highlight says it." }],
  checkedAt: AT,
  withheldReason: null,
  draftId: null,
  createdAt: AT,
  ...over,
});

const draft = (over: Partial<Draft> = {}): Draft => ({
  id: "d1",
  pitchId: "p1",
  format: "x",
  topic: "Unbounded queues",
  title: "Bounded queues, a thread",
  body: "Unbounded queues hide overload [highlight:h1].\n---\nYour take: we learned it in March [note:n1].",
  citations: [
    { ...source, owner: false, publishable: true },
    { ...source, type: "note", id: "n1", owner: true, publishable: true },
  ],
  publishedAt: null,
  publishedUrl: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

describe("the Writing desk", () => {
  it("shows pitches with angle, why now, format and their highlights and notes", async () => {
    const api = emptyApi();
    api.pitches = vi.fn(async () => ({ pitches: [pitch()] }));
    render(<WritingDeskPage api={api} />);
    const card = await screen.findByRole("article", { name: "Pitch: Unbounded queues" });
    // The heading is the pitch's few words; the angle, a sentence or two, is read under it (#389).
    expect(within(card).getByRole("heading", { name: "Unbounded queues" })).toBeTruthy();
    const angle = within(card).getByText(/An unbounded queue is an outage/);
    expect(angle.tagName).toBe("P");
    expect(within(card).getByText(/Four highlights on backpressure/)).toBeTruthy();
    expect(within(card).getByText("LinkedIn post")).toBeTruthy();
    const support = within(card).getByRole("region", { name: "Supporting highlights and notes" });
    // A highlight and the note on it carry the same words: they are printed once, under the
    // item's name, which is there once too.
    expect(within(support).getAllByText("A queue without a bound hides overload")).toHaveLength(1);
    expect(within(support).getAllByText(/Your note: This is the outage/)).toHaveLength(1);
    const links = within(support).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Backpressure, explained", "/items/i1"],
    ]);
  });

  it("names an item once under a pitch, with each of its passages (#389)", async () => {
    const api = emptyApi();
    const second = { ...source, id: "h2", quote: "Shed load at the door", note: null };
    const other = {
      ...source,
      type: "item" as const,
      id: "i2",
      itemId: "i2",
      title: "Queues do not fix overload",
      quote: null,
      note: null,
    };
    api.pitches = vi.fn(async () => ({
      pitches: [
        pitch({
          support: [source, other, second],
          claims: [{ text: "Bounds make overload visible.", sources: [source, second] }],
        }),
      ],
    }));
    render(<WritingDeskPage api={api} />);
    const card = await screen.findByRole("article", { name: "Pitch: Unbounded queues" });
    const support = within(card).getByRole("region", { name: "Supporting highlights and notes" });
    const groups = [...support.querySelectorAll(".pitch-sources > li")];
    expect(groups.map((li) => li.querySelector("a")?.textContent)).toEqual([
      "Backpressure, explained",
      "Queues do not fix overload",
    ]);
    // Both passages of the first item stand under its one name, in the order they were given.
    expect([...(groups[0]?.querySelectorAll("q") ?? [])].map((q) => q.textContent)).toEqual([
      "A queue without a bound hides overload",
      "Shed load at the door",
    ]);
    // An item cited as a whole has no passage: its name is its line.
    expect(groups[1]?.querySelectorAll("p")).toHaveLength(0);
    // A claim's sources are drawn the same way.
    const claim = within(card).getByText("Bounds make overload visible.").closest("li");
    expect(claim?.querySelectorAll(".pitch-sources > li")).toHaveLength(1);
    expect(claim?.querySelectorAll(".pitch-sources q")).toHaveLength(2);
  });

  it("asks for a starter draft only when the owner clicks", async () => {
    const api = emptyApi();
    api.pitches = vi.fn(async () => ({ pitches: [pitch()] }));
    api.requestDraft = vi.fn(async () => draft());
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign });
    render(<WritingDeskPage api={api} />);
    await screen.findByRole("article", { name: "Pitch: Unbounded queues" });
    expect(api.requestDraft).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Write a starter draft" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/desk/drafts/d1"));
    expect(api.requestDraft).toHaveBeenCalledWith("p1");
  });

  it("lets the owner set a pitch aside", async () => {
    const api = emptyApi();
    api.pitches = vi
      .fn()
      .mockResolvedValueOnce({ pitches: [pitch()] })
      .mockResolvedValue({ pitches: [] });
    api.dismissPitch = vi.fn(async () => pitch({ state: "dismissed" }));
    render(<WritingDeskPage api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Not interested" }));
    await waitFor(() => expect(screen.getByText(/No pitches right now/)).toBeTruthy());
    expect(api.dismissPitch).toHaveBeenCalledWith("p1");
  });
});

describe("the Writing desk with nothing on it", () => {
  it("says so the same way in both of its sections", async () => {
    const api = emptyApi();
    api.pitches = vi.fn(async () => ({ pitches: [] }));
    api.drafts = vi.fn(async () => ({ drafts: [] }));
    render(<WritingDeskPage api={api} />);
    const pitches = await screen.findByRole("region", { name: "Pitches" });
    const drafts = screen.getByRole("region", { name: "Drafts" });
    // One section in a frame beside one in a bare line read as two kinds of nothing.
    expect(pitches.querySelector(".empty")?.textContent).toMatch(/No pitches right now/);
    expect(drafts.querySelector(".empty")?.textContent).toMatch(/No drafts yet/);
  });
});

/** Focus leaves the title: what was written is saved at once. */
const leaveField = () => fireEvent.blur(screen.getByLabelText("Title"));

describe("a draft", () => {
  it("is edited, copied out without citation marks and marked published with a link", async () => {
    const api = emptyApi();
    api.draft = vi.fn(async () => draft());
    api.updateDraft = vi.fn(async (_id, update) => draft({ ...update }));
    api.publishDraft = vi.fn(async (_id, url) => draft({ publishedAt: AT, publishedUrl: url }));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <>
        <DraftPage api={api} draftId="d1" />
        <Notices />
      </>,
    );
    const said = () =>
      screen.getAllByRole("status").map((status) => status.querySelector("p")?.textContent);

    const sources = await screen.findByRole("region", { name: "Sources" });
    // Each source stands under the number its mark carries in the text, and no mark is printed.
    const listed = [...sources.querySelectorAll(".draft-sources > li")];
    expect(listed.map((li) => li.querySelector(".source-numbers")?.textContent)).toEqual([
      "Source 1",
      "Source 2",
    ]);
    expect(within(sources).getByText("A queue without a bound hides overload")).toBeTruthy();
    expect(within(sources).getByText(/Your note: This is the outage/)).toBeTruthy();
    expect(sources.textContent).not.toMatch(/\[(highlight|note|item):/);
    // The editor shows those numbers where the stored text holds the marks.
    const editor = screen.getByRole("textbox", { name: "Draft" }) as HTMLTextAreaElement;
    expect(editor.value).toBe(
      "Unbounded queues hide overload [source\u00a01].\n---\nYour take: we learned it in March [source\u00a02].",
    );
    // What is counted is what leaves: the two marks are no part of the posts.
    expect(screen.getByText("70 characters")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Why I bound queues" } });
    leaveField();
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith("d1", {
        title: "Why I bound queues",
        body: draft().body,
        format: "x",
        basedOn: AT,
      }),
    );
    // That it is saved stands at the top of the page, in sight while writing (#934).
    await waitFor(() => expect(document.querySelector(".save-mark")?.textContent).toBe("Saved"));

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "Unbounded queues hide overload.\n\nYour take: we learned it in March.",
      ),
    );
    await waitFor(() => expect(said()).toEqual(["Copied. Paste it where you publish."]));

    fireEvent.change(screen.getByLabelText(/Link to where you published it/), {
      target: { value: "https://x.com/owner/status/1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark published" }));
    await waitFor(() =>
      expect(api.publishDraft).toHaveBeenCalledWith("d1", "https://x.com/owner/status/1"),
    );
    expect(await screen.findByRole("link", { name: "https://x.com/owner/status/1" })).toBeTruthy();
    expect(said()).toEqual(["Marked published. The Publicist will not pitch this topic again."]);
  });

  it("stores a mark where the editor shows a source's number (#389)", async () => {
    const api = emptyApi();
    let saved = draft();
    api.draft = vi.fn(async () => saved);
    api.updateDraft = vi.fn(async (_id, update) => {
      saved = draft({ ...saved, ...update });
      return saved;
    });
    render(<DraftPage api={api} draftId="d1" />);
    const editor = (await screen.findByRole("textbox", { name: "Draft" })) as HTMLTextAreaElement;
    // The owner cites the first source once more and writes a number no source has.
    fireEvent.change(editor, {
      target: {
        value: "Bound every queue [source 1]. Shed load early [source 1] [source 7].",
      },
    });
    // The field keeps what was typed, with a space in each number that does not break a line; a
    // number no source has stays as it was typed.
    expect(editor.value).toBe(
      "Bound every queue [source\u00a01]. Shed load early [source\u00a01] [source 7].",
    );
    leaveField();
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith("d1", {
        title: "Bounded queues, a thread",
        body: "Bound every queue [highlight:h1]. Shed load early [highlight:h1] [source 7].",
        format: "x",
        basedOn: AT,
      }),
    );
  });

  it("shows the marks as they are stored when the text already says a source's number", async () => {
    const api = emptyApi();
    // "[source 1]" typed as words, where no mark stood: shown as a number it would be stored as
    // a mark, so this draft is shown as it is stored, and its sources name their marks.
    const body = "See [source 1] in the appendix. Queues hide overload [highlight:h1].";
    api.draft = vi.fn(async () =>
      draft({ body, citations: [{ ...source, owner: false, publishable: true }] }),
    );
    api.updateDraft = vi.fn(async (_id, update) => draft({ body, ...update }));
    render(<DraftPage api={api} draftId="d1" />);
    const editor = (await screen.findByRole("textbox", { name: "Draft" })) as HTMLTextAreaElement;
    expect(editor.value).toBe(body);
    const sources = screen.getByRole("region", { name: "Sources" });
    expect(within(sources).getByText("[highlight:h1]")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Appendix" } });
    leaveField();
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith("d1", {
        title: "Appendix",
        body,
        format: "x",
        basedOn: AT,
      }),
    );
  });

  it("says nothing about marks under a draft that cites nothing", async () => {
    const api = emptyApi();
    api.draft = vi.fn(async () =>
      draft({ format: "linkedin", body: "My own words.", citations: [] }),
    );
    render(<DraftPage api={api} draftId="d1" />);
    const sources = await screen.findByRole("region", { name: "Sources" });
    expect(within(sources).getByText("This draft cites nothing from your library.")).toBeTruthy();
    expect(screen.queryByText(/\[source 1\]/)).toBeNull();
    expect(screen.getByText("13 characters")).toBeTruthy();
  });

  it("has a title that wraps: a pasted line break is a space, and Enter saves (decision 908)", async () => {
    const api = emptyApi();
    api.draft = vi.fn(async () => draft());
    api.updateDraft = vi.fn(async (_id, update) => draft({ ...update }));
    render(<DraftPage api={api} draftId="d1" />);
    await screen.findByRole("region", { name: "Sources" });
    const title = screen.getByLabelText("Title") as HTMLTextAreaElement;
    // A field that wraps, so a long title is read whole: one line of input cut it mid-word.
    expect(title.tagName).toBe("TEXTAREA");
    fireEvent.change(title, { target: { value: "Why I bound\nevery queue" } });
    expect(title.value).toBe("Why I bound every queue");
    // Enter never makes a second line: it saves, as it did in the one-line field.
    const typed = fireEvent.keyDown(title, { key: "Enter" });
    expect(typed).toBe(false);
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith("d1", {
        title: "Why I bound every queue",
        body: draft().body,
        format: "x",
        basedOn: AT,
      }),
    );
  });

  it("says a save that did not work, and keeps what was written", async () => {
    const api = emptyApi();
    api.draft = vi.fn(async () => draft());
    api.updateDraft = vi
      .fn()
      .mockRejectedValueOnce(new Error("Ink & Wit could not answer just now."))
      .mockImplementation(async (_id, update) => draft({ ...update }));
    render(
      <>
        <DraftPage api={api} draftId="d1" />
        <Notices />
      </>,
    );
    await screen.findByRole("region", { name: "Sources" });
    const title = screen.getByLabelText("Title") as HTMLTextAreaElement;
    fireEvent.change(title, { target: { value: "Why I bound queues" } });
    leaveField();
    const cards = () => [...document.querySelectorAll(".notice-card")].map((c) => c.textContent);
    await waitFor(() => expect(cards().join()).toContain("Ink & Wit could not answer just now."));
    // Nothing is written under the page's last line, out of sight of the bar that was pressed.
    expect(document.querySelector('.reader-page [role="alert"]')).toBeNull();
    expect(title.value).toBe("Why I bound queues");
    expect(document.querySelector(".save-mark")?.textContent).toBe("Not saved");
    // The next try works, and the failure goes.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(cards()).toEqual([]));
    expect(document.querySelector(".save-mark")?.textContent).toBe("Saved");
  });

  it("saves unsaved edits before it is marked published (#274)", async () => {
    const api = emptyApi();
    let saved = draft();
    api.draft = vi.fn(async () => saved);
    api.updateDraft = vi.fn(async (_id, update) => {
      saved = draft({ ...saved, ...update });
      return saved;
    });
    api.publishDraft = vi.fn(async (_id, url) => ({
      ...saved,
      publishedAt: AT,
      publishedUrl: url,
    }));
    render(<DraftPage api={api} draftId="d1" />);
    await screen.findByRole("region", { name: "Sources" });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Edited, not saved" } });
    fireEvent.change(screen.getByLabelText(/Link to where you published it/), {
      target: { value: "https://x.com/owner/status/1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark published" }));
    await waitFor(() => expect(api.publishDraft).toHaveBeenCalled());
    expect(api.updateDraft).toHaveBeenCalledWith("d1", {
      title: "Edited, not saved",
      body: draft().body,
      format: "x",
      basedOn: AT,
    });
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Edited, not saved");
  });

  it("cannot be copied or published while it cites material marked not for publication", async () => {
    const api = emptyApi();
    api.draft = vi.fn(async () =>
      draft({ citations: [{ ...source, owner: false, publishable: false }] }),
    );
    render(<DraftPage api={api} draftId="d1" />);
    expect(
      await screen.findByText(/Marked "not for publication" or "do not process": remove it/),
    ).toBeTruthy();
    expect((screen.getByRole("button", { name: "Copy" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Link to where you published it/), {
      target: { value: "https://x.com/owner/status/1" },
    });
    expect(
      (screen.getByRole("button", { name: "Mark published" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("Membership", () => {
  it("has a Publicist section", async () => {
    const api = emptyApi();
    const current: Membership = {
      settings: {
        interests: [],
        exclusions: [],
        boldness: "balanced",
        bulletinFrequency: "daily",
        pushNotifications: false,
        recall: true,
        connectors: {},
        publicist: { formats: ["x", "linkedin", "article"], pitchesPerWeek: 3, notes: "" },
      },
      rest: null,
      notes: "",
      connectorSections: [],
      updatedAt: AT,
    };
    api.membership = vi.fn(async () => current);
    api.updateMembership = vi.fn(async () => current);
    render(<MembershipPage api={api} search="?section=publicist" />);
    const section = await screen.findByRole("group", { name: "Publicist" });
    // No screen shows the build commits (decisions 600 and 601).
    expect(screen.queryByText("About this build")).toBeNull();
    expect(screen.queryByTestId("api-commit")).toBeNull();
    // A box saves as it is ticked; the number and the notes when their field is left (#368).
    fireEvent.click(within(section).getByLabelText("LinkedIn post"));
    await waitFor(() => expect(api.updateMembership).toHaveBeenCalledTimes(1));
    // Only what changed is sent, so a setting changed on another device is not put back.
    expect(vi.mocked(api.updateMembership).mock.calls[0]?.[0]).toEqual({
      settings: { publicist: { formats: ["x", "article"] } },
    });
    fireEvent.change(within(section).getByLabelText("Most pitches a week"), {
      target: { value: "1" },
    });
    const notes = within(section).getByLabelText("Notes to the Publicist");
    fireEvent.change(notes, { target: { value: "For engineers." } });
    fireEvent.blur(notes);
    await waitFor(() => expect(api.updateMembership).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.updateMembership).mock.calls[1]?.[0]).toEqual({
      settings: { publicist: { pitchesPerWeek: 1, notes: "For engineers." } },
    });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
