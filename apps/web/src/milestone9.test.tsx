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
    expect(within(card).getByText(/An unbounded queue is an outage/)).toBeTruthy();
    expect(within(card).getByText(/Four highlights on backpressure/)).toBeTruthy();
    expect(within(card).getByText(/LinkedIn post/)).toBeTruthy();
    const support = within(card).getByRole("region", { name: "Supporting highlights and notes" });
    expect(within(support).getAllByText("A queue without a bound hides overload")).toHaveLength(2);
    expect(within(support).getAllByText(/Your note: This is the outage/)).toHaveLength(2);
    expect(
      within(support)
        .getAllByRole("link", { name: "Backpressure, explained" })[0]
        ?.getAttribute("href"),
    ).toBe("/items/i1");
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
    expect(within(sources).getByText(/Source:/)).toBeTruthy();
    expect(within(sources).getByText(/Your note:/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Why I bound queues" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateDraft).toHaveBeenCalledWith("d1", {
        title: "Why I bound queues",
        body: draft().body,
        format: "x",
      }),
    );
    // What was done is said in the one place for notices, each in the last one's place (#374).
    await waitFor(() => expect(said()).toEqual(["Saved."]));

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
      budgetEur: 10,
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
