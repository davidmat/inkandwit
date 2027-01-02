import type { Activity, Interest, Membership, MembershipCard } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ActivityPage } from "./Librarian";
import {
  INTERESTS_SHOWN,
  interestLevel,
  MembershipPage,
  PARTS,
  partFrom,
  partHref,
} from "./Membership";
import { emptyApi } from "./testing";

afterEach(cleanup);

const AT = Date.UTC(2026, 11, 8, 9);

const activity = (over: Partial<Activity>): Activity => ({
  id: "x1",
  role: "librarian",
  origin: null,
  action: "move_to_stacks",
  targetType: "item",
  targetId: "i1",
  summary: "Moved “Forgotten essay” to the Archive",
  reason: "Untouched for 90 days.",
  undoneAt: null,
  createdAt: AT,
  ...over,
});

const membership = (over: Partial<Membership> = {}): Membership => ({
  settings: {
    interests: ["distributed systems"],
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
  connectorSections: [
    {
      kind: "newsletter",
      label: "Newsletters",
      fields: [{ name: "address", label: "Forwarding address", type: "text", required: false }],
    },
  ],
  updatedAt: null,
  ...over,
});

describe("the activity log", () => {
  it("lists actions with their reasons and undoes one with one tap", async () => {
    const undo = vi.fn(async (id: string) => activity({ id, undoneAt: AT + 5 }));
    const api: Api = {
      ...emptyApi(),
      activity: vi.fn(async () => ({ activities: [activity({})], next: null })),
      undo,
    };
    render(<ActivityPage api={api} />);
    expect(await screen.findByText("Moved “Forgotten essay” to the Archive")).toBeTruthy();
    expect(screen.getByText(/Untouched for 90 days/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Undo: Moved “Forgotten essay” to the Archive" }),
    );
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(undo).toHaveBeenCalledWith("x1");
  });
});

describe("a page shared with the admin, in the activity log (decision 847)", () => {
  it("is the owner's own line, found by itself, and Undo stops the share", async () => {
    const shared = activity({
      id: "s1",
      role: "owner",
      action: "report_problem",
      summary: "Shared “Forgotten essay” with the admin for 30 days",
      reason: "The code lost its line breaks.",
    });
    const list = vi.fn(async (_before?: string, only: { role?: string } = {}) => ({
      activities: only.role === "owner" ? [shared] : [shared, activity({})],
      next: null,
    }));
    const undo = vi.fn(async (id: string) => ({ ...shared, id, undoneAt: AT + 5 }));
    const api: Api = { ...emptyApi(), activity: list as Api["activity"], undo };
    render(<ActivityPage api={api} />);
    expect(await screen.findByText(shared.summary)).toBeTruthy();
    // By whom, and why, in the member's words.
    expect(screen.getByText(/You: The code lost its line breaks\./)).toBeTruthy();
    const by = screen.getByRole("combobox", { name: "By" });
    expect(within(by).getByRole("option", { name: "By you" })).toBeTruthy();
    fireEvent.change(by, { target: { value: "owner" } });
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(undefined, { role: "owner" }));
    await waitFor(() => expect(screen.queryByText(/Untouched for 90 days/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: `Undo: ${shared.summary}` }));
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(undo).toHaveBeenCalledWith("s1");
  });
});

describe("the activity log's pages", () => {
  it("loads the next page once for a double click on its button (#275)", async () => {
    const activityPage = vi.fn(async (before?: string) =>
      before
        ? { activities: [activity({ id: "x2", summary: "Older one" })], next: null }
        : { activities: [activity({})], next: "x1" },
    );
    const api: Api = { ...emptyApi(), activity: activityPage };
    render(<ActivityPage api={api} />);
    const more = await screen.findByRole("button", { name: "Show earlier changes" });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(await screen.findByText("Older one")).toBeTruthy();
    expect(activityPage.mock.calls.filter(([before]) => before)).toHaveLength(1);
    expect(screen.getAllByText("Older one")).toHaveLength(1);
  });
});

describe("the activity log's filters", () => {
  it("asks the API for one place's changes or one role's, so they are found beyond a page (#369)", async () => {
    type Only = { about?: string; role?: string };
    const list = vi.fn(async (_before?: string, only: Only = {}) => ({
      activities:
        only.about === "library"
          ? [activity({ id: "l1", summary: "Archived one" })]
          : only.about === "periodicals"
            ? []
            : only.role === "publicist"
              ? [activity({ id: "p1", role: "publicist", summary: "Pitched one" })]
              : [
                  activity({ id: "e1", targetType: "page", summary: "Revised one" }),
                  activity({ id: "p1", role: "publicist", summary: "Pitched one" }),
                ],
      next: null,
    }));
    const api: Api = { ...emptyApi(), activity: list as Api["activity"] };
    render(<ActivityPage api={api} />);
    expect(await screen.findByText("Revised one")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Everything" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(await screen.findByText("Archived one")).toBeTruthy();
    expect(screen.queryByText("Revised one")).toBeNull();
    expect(list).toHaveBeenLastCalledWith(undefined, { about: "library" });
    // Both at once, and a choice that finds nothing keeps the filters to choose again.
    fireEvent.click(screen.getByRole("button", { name: "Feeds" }));
    fireEvent.change(screen.getByRole("combobox", { name: "By" }), {
      target: { value: "publicist" },
    });
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(undefined, { about: "periodicals", role: "publicist" }),
    );
    expect(await screen.findByText(/No changes like that/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Everything" }));
    expect(await screen.findByText("Pitched one")).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith(undefined, { role: "publicist" });
  });

  it("offers no filters for a log that holds nothing", async () => {
    render(<ActivityPage api={emptyApi()} />);
    expect(await screen.findByText(/Nothing has been changed for you yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Everything" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "By" })).toBeNull();
  });
});

describe("a change in the log leads to what it changed (#926)", () => {
  it("opens an item, a page or a draft that is still there, and is plain text otherwise", async () => {
    const activities = [
      activity({ id: "1", summary: "An item", there: true }),
      activity({ id: "2", summary: "A page", targetType: "page", targetId: "p1", there: true }),
      activity({ id: "3", summary: "A draft", targetType: "draft", targetId: "d1", there: true }),
      activity({ id: "4", summary: "One gone", there: false }),
      activity({ id: "5", summary: "A source", targetType: "source", targetId: "s1" }),
    ];
    const api: Api = { ...emptyApi(), activity: vi.fn(async () => ({ activities, next: null })) };
    render(<ActivityPage api={api} />);
    expect((await screen.findByRole("link", { name: "An item" })).getAttribute("href")).toBe(
      "/items/i1",
    );
    const href = (name: string) => screen.queryByRole("link", { name })?.getAttribute("href");
    expect(href("A page")).toBe("/encyclopedia/p1");
    expect(href("A draft")).toBe("/desk/drafts/d1");
    expect(href("One gone")).toBeUndefined();
    expect(href("A source")).toBeUndefined();
    expect(screen.getByRole("button", { name: "Undo: An item" })).toBeTruthy();
  });
});

describe("the activity log by day", () => {
  it("gives a day a label, a change its time, and folds a day's revisions of one page (#369)", async () => {
    // A year that is over, so that the label names it whenever the test runs.
    const day = new Date(2025, 5, 3);
    const hour = (h: number, m = 0) => new Date(2025, 5, 3, h, m).getTime();
    const revisions = Array.from({ length: 10 }, (_, i) =>
      activity({
        id: `r${i}`,
        action: "revise_page",
        targetType: "page",
        targetId: "pg1",
        summary: `Revised “Agent scaffolding” (${i % 2 ? "Tools" : "Memory"})`,
        reason: `Reason ${i}.`,
        createdAt: hour(9, 0) - i * 20 * 60_000,
      }),
    );
    const undo = vi.fn(async (id: string) =>
      activity({ ...(revisions.find((r) => r.id === id) as Activity), undoneAt: hour(12) }),
    );
    const api: Api = {
      ...emptyApi(),
      activity: vi.fn(async () => ({
        activities: [activity({ id: "i1", createdAt: hour(10) }), ...revisions],
        next: null,
      })),
      undo,
    };
    render(<ActivityPage api={api} />);
    const label = new Intl.DateTimeFormat(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(day);
    const section = await screen.findByRole("region", { name: label });
    expect(within(section).getByRole("heading", { level: 2, name: label })).toBeTruthy();
    const rows = within(section).getByRole("list", { name: `Changes, ${label}` });
    // Eleven changes, two rows.
    expect([...rows.children]).toHaveLength(2);
    const [single, fold] = [...rows.children] as [HTMLElement, HTMLElement];
    const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
    expect(within(single).getByText(time.format(hour(10))).tagName).toBe("TIME");
    expect(within(fold).getByText("Revised “Agent scaffolding”")).toBeTruthy();
    expect(fold.querySelector("small.meta")?.textContent).toBe(
      `10 times, ${time.format(hour(9, 0) - 9 * 20 * 60_000)} to ${time.format(hour(9))} · Librarian`,
    );
    // Each revision keeps its own reason and Undo, behind the row.
    expect(fold.querySelector("details")?.open).toBe(false);
    expect(within(fold).getByText("Show each of the 10")).toBeTruthy();
    const each = within(fold).getByRole("list", { name: "Each: Revised “Agent scaffolding”" });
    expect(each.children).toHaveLength(10);
    expect(within(each).getByText(/Reason 3\./)).toBeTruthy();
    // A change under the row is undone by itself; its Undo is told apart by its time.
    fireEvent.click(
      within(each).getByRole("button", {
        name: `Undo: Revised “Agent scaffolding” (Tools), ${time.format(hour(9, 0) - 20 * 60_000)}`,
        hidden: true,
      }),
    );
    await waitFor(() => expect(undo).toHaveBeenCalledWith("r1"));
    expect(await within(each).findByText("Undone")).toBeTruthy();
    expect(each.children).toHaveLength(10);
  });
});

const CARD: MembershipCard = {
  name: "Ada Reader",
  memberSince: Date.UTC(2026, 11, 7, 12),
  memberNumber: 42,
  items: 1234,
  highlights: 56,
  pages: 7,
};

describe("Membership", () => {
  it("opens the Account part on the way back from Google, and says what came of it", async () => {
    // The address the API sends the browser back to (`PLACE` in the API's google-sign-in.ts).
    const back = "?section=account&google=added";
    window.history.replaceState(null, "", `/membership${back}`);
    try {
      expect(partFrom(back)).toBe("account");
      const api: Api = { ...emptyApi(), membership: vi.fn(async () => membership()) };
      render(<MembershipPage api={api} search={back} />);
      expect(
        await screen.findByRole("heading", { level: 2, name: "Ways to sign in" }),
      ).toBeTruthy();
      expect(await screen.findByText(/Your Google account is added/)).toBeTruthy();
      // The outcome is said once; the address still names the part, so a reload opens it again.
      expect(window.location.search).toBe("?section=account");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("has no Save button: a field saves itself, and says so beside its words (#368)", async () => {
    const updateMembership = vi.fn(async () => membership({ notes: "Short answers." }));
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} search="?section=librarian" />);
    const notes = await screen.findByLabelText("Notes to the Librarian");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    // Words are sent when their field is left, and only they are sent.
    fireEvent.change(notes, { target: { value: "Short answers." } });
    expect(updateMembership).not.toHaveBeenCalled();
    fireEvent.blur(notes);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(updateMembership).toHaveBeenCalledWith({ notes: "Short answers." });
    const field = notes.closest(".field") as HTMLElement;
    expect(within(field).getByText("Saved")).toBeTruthy();
    // The mark is beside the field's words, and is no part of the field's name.
    expect(screen.getByRole("textbox", { name: "Notes to the Librarian" })).toBe(notes);
    // A choice is sent as it is made; the mark moves to it.
    fireEvent.click(screen.getByLabelText(/Recall cards/));
    await waitFor(() =>
      expect(updateMembership).toHaveBeenLastCalledWith({ settings: { recall: false } }),
    );
    await waitFor(() => expect(within(field).queryByText("Saved")).toBeNull());
  });

  it("shows one part at a time, named in the address (#368)", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      membershipCard: vi.fn(async () => CARD),
    };
    const view = render(<MembershipPage api={api} />);
    const contents = await screen.findByRole("navigation", { name: "Membership sections" });
    // Membership itself is the card; every other part has an address of its own.
    expect(
      within(contents)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual(PARTS.map((part) => [part.label, partHref(part.id)]));
    expect(partHref("card")).toBe("/membership");
    expect(partHref("about-you")).toBe("/membership?section=about-you");
    const current = () => contents.querySelector('[aria-current="page"]')?.textContent;
    expect(current()).toBe("Your card");
    expect(screen.getByRole("heading", { level: 1, name: "Membership" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your membership card" })).toBeTruthy();
    expect(screen.queryByLabelText("Notes to the Librarian")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Keyboard shortcuts" })).toBeNull();
    // The address changed (a link, Back): the part it names is shown, and the tab says which.
    view.rerender(<MembershipPage api={api} search="?section=device" />);
    expect(current()).toBe("This device");
    expect(screen.queryByRole("heading", { name: "Your membership card" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.getByText("Open the focused row")).toBeTruthy();
    // Feeds' keys are listed too (epic #152).
    expect(screen.getByRole("heading", { name: "In Feeds" })).toBeTruthy();
    expect(screen.getByText("Check for new entries")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Appearance" })).toBeTruthy();
    expect(document.title).toMatch(/^This device · /);
    // Beside the list of parts the page keeps its name; no way back is needed.
    expect(screen.getByRole("heading", { level: 1, name: "Membership" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Back to Membership" })).toBeNull();
    view.rerender(<MembershipPage api={api} search="?section=account" />);
    expect(current()).toBe("Account");
    for (const name of ["E-mail address", "Ways to sign in", "Delete your account"])
      expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
    // A name this page does not know is the card.
    expect(partFrom("?section=nowhere")).toBe("card");
    expect(partFrom("")).toBe("card");
    view.rerender(<MembershipPage api={api} search="?section=nowhere" />);
    expect(current()).toBe("Your card");
    view.unmount();
    expect(document.title).not.toMatch(/This device|Account/);
  });

  it("lists the parts under the card in a narrow window, and gives a part a page with a way back (#368)", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: media === "(max-width: 900px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      const api: Api = {
        ...emptyApi(),
        membership: vi.fn(async () => membership()),
        membershipCard: vi.fn(async () => CARD),
      };
      const view = render(<MembershipPage api={api} />);
      const contents = await screen.findByRole("navigation", { name: "Membership sections" });
      expect(screen.getByRole("heading", { level: 1, name: "Membership" })).toBeTruthy();
      // The card is on the page already, so the list has every part but it, each with what is in it.
      const rows = within(contents).getAllByRole("link");
      expect(rows.map((row) => row.getAttribute("href"))).toEqual(
        PARTS.filter((part) => part.id !== "card").map((part) => partHref(part.id)),
      );
      expect(rows[0]?.querySelector("strong")?.textContent).toBe("The Librarian");
      expect(rows[0]?.querySelector("small")?.textContent).toBe(PARTS[1].about);
      for (const part of PARTS.slice(1)) expect(part.about.length).toBeGreaterThan(20);
      expect(screen.getByRole("heading", { name: "Your membership card" })).toBeTruthy();
      expect(contents.compareDocumentPosition(screen.getByRole("heading", { level: 2 }))).toBe(
        Node.DOCUMENT_POSITION_PRECEDING,
      );
      expect(screen.queryByRole("link", { name: "Back to Membership" })).toBeNull();
      // A part is a page: its name is the title, the round arrow leads back, and the list is gone.
      view.rerender(<MembershipPage api={api} search="?section=account" />);
      expect(screen.getByRole("heading", { level: 1, name: "Account" })).toBeTruthy();
      const back = screen.getByRole("link", { name: "Back to Membership" });
      expect(back.getAttribute("href")).toBe("/membership");
      expect(back.className).toBe("icon-button");
      expect(back.parentElement?.className).toBe("reader-bar page-bar");
      expect(back.parentElement?.firstElementChild).toBe(back);
      expect(screen.queryByRole("navigation", { name: "Membership sections" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Your membership card" })).toBeNull();
      expect(screen.getByRole("heading", { level: 2, name: "E-mail address" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lists no keyboard shortcuts where nothing can point, and does not promise them (#390)", async () => {
    // A phone: a narrow window, and no pointer that hovers.
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: media === "(max-width: 900px)" || media === "(any-hover: none)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      const api: Api = {
        ...emptyApi(),
        membership: vi.fn(async () => membership()),
        membershipCard: vi.fn(async () => CARD),
      };
      const view = render(<MembershipPage api={api} />);
      const contents = await screen.findByRole("navigation", { name: "Membership sections" });
      const device = within(contents).getByRole("link", { name: /This device/ });
      expect(device.querySelector("small")?.textContent).toBe(
        "Notifications, offline copies, appearance and reading.",
      );
      view.rerender(<MembershipPage api={api} search="?section=device" />);
      expect(screen.getByRole("group", { name: "Appearance" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Keyboard shortcuts" })).toBeNull();
      expect(screen.queryByText("Open the focused row")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends what was typed when the page turns to another part (#368)", async () => {
    const updateMembership = vi.fn(async () => membership());
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    const view = render(<MembershipPage api={api} search="?section=librarian" />);
    fireEvent.change(await screen.findByLabelText("Notes to the Librarian"), {
      target: { value: "Short answers." },
    });
    expect(updateMembership).not.toHaveBeenCalled();
    // Back, or a link followed from the keyboard, leaves no field first.
    view.rerender(<MembershipPage api={api} search="?section=publicist" />);
    await waitFor(() => expect(updateMembership).toHaveBeenCalledWith({ notes: "Short answers." }));
    expect(screen.getByLabelText("Notes to the Publicist")).toBeTruthy();
    // The other part's fields kept their own words.
    view.rerender(<MembershipPage api={api} search="?section=librarian" />);
    const notes = screen.getByRole("textbox", { name: "Notes to the Librarian" });
    expect((notes as HTMLTextAreaElement).value).toBe("Short answers.");
  });

  it("edits settings, Notes to the Librarian and connector account settings", async () => {
    const updateMembership = vi.fn(async () => membership({ notes: "Prefer primary sources." }));
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} search="?section=librarian" />);
    const interests = await screen.findByLabelText(/Interests/);
    expect((interests as HTMLTextAreaElement).value).toBe("distributed systems");
    // Words typed in several fields before any is left go together, each as it stands.
    fireEvent.change(interests, { target: { value: "distributed systems\nlinguistics\n" } });
    fireEvent.change(screen.getByLabelText(/Exclusions/), { target: { value: "sponsored" } });
    fireEvent.change(screen.getByLabelText("Notes to the Librarian"), {
      target: { value: "Prefer primary sources." },
    });
    const address = screen.getByLabelText(/Forwarding address/);
    fireEvent.change(address, { target: { value: "me@in.example" } });
    fireEvent.blur(address);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(updateMembership).toHaveBeenCalledWith({
      settings: {
        interests: ["distributed systems", "linguistics"],
        exclusions: ["sponsored"],
        connectors: { newsletter: { address: "me@in.example" } },
      },
      notes: "Prefer primary sources.",
    });
    // The field keeps what was typed: the answer does not rewrite it.
    expect((interests as HTMLTextAreaElement).value).toBe("distributed systems\nlinguistics\n");
    fireEvent.change(screen.getByLabelText(/How bold/), { target: { value: "cautious" } });
    await waitFor(() =>
      expect(updateMembership).toHaveBeenLastCalledWith({ settings: { boldness: "cautious" } }),
    );
  });

  it("keeps what was typed when a save fails, says why, and tries again when asked (#274)", async () => {
    let online = false;
    const updateMembership = vi.fn(async () => {
      if (!online) throw new Error("You are offline.");
      return membership();
    });
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    const view = render(<MembershipPage api={api} search="?section=librarian" />);
    const notes = await screen.findByLabelText("Notes to the Librarian");
    fireEvent.change(notes, { target: { value: "Prefer primary sources." } });
    fireEvent.blur(notes);
    const offline = await screen.findByText(/Not saved: You are offline/);
    expect(offline.getAttribute("role")).toBe("alert");
    expect((notes as HTMLTextAreaElement).value).toBe("Prefer primary sources.");
    // Another part is opened: it says that a change under The Librarian was not saved, and why.
    online = true;
    view.rerender(<MembershipPage api={api} search="?section=publicist" />);
    const elsewhere = screen.getByRole("alert");
    expect(elsewhere.textContent).toContain(
      "A change under The Librarian was not saved: You are offline.",
    );
    expect(
      within(elsewhere).getByRole("link", { name: "The Librarian" }).getAttribute("href"),
    ).toBe("/membership?section=librarian");
    // Another field is saved meanwhile: "Saved" is its own, and the notes are still not saved.
    const pitch = screen.getByLabelText("Notes to the Publicist");
    fireEvent.change(pitch, { target: { value: "For engineers." } });
    fireEvent.blur(pitch);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(updateMembership).toHaveBeenLastCalledWith({
      settings: { publicist: { notes: "For engineers." } },
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "A change under The Librarian was not saved",
    );
    // Back in its part the field says so itself, once, with the words that were typed.
    view.rerender(<MembershipPage api={api} search="?section=librarian" />);
    expect(screen.getByRole("alert").textContent).toContain("Not saved: You are offline.");
    const again = screen.getByLabelText(/Notes to the Librarian/) as HTMLTextAreaElement;
    const field = again.closest(".field") as HTMLElement;
    expect(again.value).toBe("Prefer primary sources.");
    expect(within(field).getByText("Not saved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(updateMembership).toHaveBeenLastCalledWith({ notes: "Prefer primary sources." }),
    );
    await waitFor(() => expect(screen.queryByText(/Not saved/)).toBeNull());
    expect(within(field).getByText("Saved")).toBeTruthy();
  });

  it("says in the part that is shown when words typed in another could not be saved (#368)", async () => {
    let online = false;
    const updateMembership = vi.fn(async () => {
      if (!online) throw new Error("You are offline.");
      return membership();
    });
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      membershipCard: vi.fn(async () => CARD),
      updateMembership,
    };
    const view = render(<MembershipPage api={api} search="?section=publicist" />);
    fireEvent.change(await screen.findByLabelText("Notes to the Publicist"), {
      target: { value: "For engineers." },
    });
    // The page turns before the field is left: the words are sent, and the answer comes after.
    view.rerender(<MembershipPage api={api} />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "A change under The Publicist was not saved: You are offline.",
    );
    expect(updateMembership).toHaveBeenCalledWith({
      settings: { publicist: { notes: "For engineers." } },
    });
    online = true;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(updateMembership).toHaveBeenCalledTimes(2);
  });

  it("says in one line that the Librarian is resting, with no amount and no budget", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership({ rest: { until: Date.UTC(2027, 0, 1) } })),
      membershipCard: vi.fn(async () => CARD),
    };
    const view = render(<MembershipPage api={api} search="?section=librarian" />);
    const note = await screen.findByRole("note");
    expect(note.textContent).toMatch(
      /^The Librarian is resting until .*1.*\. Saving, reading and search go on as always\.$/,
    );
    // Fair use is the admin's to see (decision 840): no field or figure of it in this part,
    expect(screen.queryByLabelText(/budget/i)).toBeNull();
    expect(view.container.textContent).not.toMatch(/budget|allowance|€|EUR|\d\s?%/i);
    // and no part of Membership names money, in its name, its line or what it shows.
    for (const part of PARTS) {
      view.rerender(<MembershipPage api={api} search={`?section=${part.id}`} />);
      await waitFor(() => expect(view.container.textContent).not.toBe(""));
      expect(`${part.label} ${part.about}`, part.id).not.toMatch(/budget|allowance|cost|€|EUR/i);
      expect(view.container.textContent, part.id).not.toMatch(/budget|allowance|€|EUR/i);
    }
    expect(partFrom("?section=budget")).toBe("card");
  });

  it("keeps the extension and the connector in a part of their own (decision 848)", async () => {
    const store = "https://chromewebstore.google.com/detail/abcdefghijklmnopabcdefghijklmnop";
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      setup: vi.fn(async () => ({ extensionStore: store, connector: "https://mcp.test/mcp" })),
    };
    expect(PARTS.find((part) => part.id === "connections")?.label).toBe("Extension and assistants");
    expect(partHref("connections")).toBe("/membership?section=connections");
    render(<MembershipPage api={api} search="?section=connections" />);
    expect(await screen.findByRole("heading", { name: "The Chrome extension" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Assistants" })).toBeTruthy();
    expect(
      (await screen.findByRole("link", { name: "Get the extension" })).getAttribute("href"),
    ).toBe(store);
    expect(screen.getByText("https://mcp.test/mcp").tagName).toBe("CODE");
  });

  it("keeps the terms of use and the privacy policy under Account", async () => {
    const api: Api = { ...emptyApi(), membership: vi.fn(async () => membership()) };
    render(<MembershipPage api={api} search="?section=account" />);
    expect((await screen.findByRole("link", { name: "terms of use" })).getAttribute("href")).toBe(
      "https://inkandwit.app/terms",
    );
    expect(screen.getByRole("link", { name: "privacy policy" }).getAttribute("href")).toBe(
      "https://inkandwit.app/privacy",
    );
  });

  it("shows no line about resting while the Librarian works", async () => {
    const api: Api = { ...emptyApi(), membership: vi.fn(async () => membership()) };
    render(<MembershipPage api={api} search="?section=librarian" />);
    await screen.findByLabelText(/Interests/);
    expect(screen.queryByText(/resting/)).toBeNull();
  });

  it("shows the learned interest profile and takes the owner's corrections", async () => {
    const learned: Interest = {
      id: "t1",
      kind: "topic",
      key: "crypto",
      learned: 0.6,
      evidence: 4,
      adjustment: 0,
      correction: null,
      weight: 0.6,
      updatedAt: AT,
    };
    let profile = [learned];
    const correctInterest = vi.fn(
      async (kind: Interest["kind"], key: string, correction: number | null) => {
        const corrected = {
          ...learned,
          kind,
          key,
          correction,
          weight: correction ?? learned.learned,
        };
        profile = [corrected];
        return corrected;
      },
    );
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      interests: vi.fn(async () => ({ interests: profile })),
      correctInterest,
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    const line = await screen.findByRole("listitem", { name: "Topic crypto" });
    expect(within(line).getByText(/learned from 4 signals/)).toBeTruthy();
    // A bar of five steps in place of the score: 0.6 is "More of this".
    expect(within(line).getByRole("img", { name: "More of this" })).toBeTruthy();
    expect(within(line).queryByText("+0.60")).toBeNull();
    const less = within(line).getByRole("button", { name: "Less of this: crypto" });
    expect(less.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(less);
    await waitFor(() => expect(correctInterest).toHaveBeenCalledWith("topic", "crypto", -1));
    const corrected = await screen.findByRole("listitem", { name: "Topic crypto" });
    await waitFor(() => expect(within(corrected).getByText("set by you")).toBeTruthy());
    expect(within(corrected).getByRole("img", { name: "Much less of this" })).toBeTruthy();
    // The choice shows as chosen, and choosing it once more goes back to what was learned.
    const chosen = within(corrected).getByRole("button", { name: "Less of this: crypto" });
    expect(chosen.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chosen);
    await waitFor(() => expect(correctInterest).toHaveBeenLastCalledWith("topic", "crypto", null));
    await waitFor(() => expect(screen.getByText(/learned from 4 signals/)).toBeTruthy());
  });

  it("shows the ten strongest interests of a long profile, and all of them when asked (#368)", async () => {
    const profile: Interest[] = Array.from({ length: 63 }, (_, n) => ({
      id: `t${n}`,
      kind: "topic",
      key: `subject ${n + 1}`,
      learned: 1 - n / 63,
      evidence: 5,
      adjustment: 0,
      correction: null,
      weight: 1 - n / 63,
      updatedAt: AT,
    }));
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      interests: vi.fn(async () => ({ interests: profile })),
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    await screen.findByRole("listitem", { name: "Topic subject 1" });
    const rows = () => screen.getAllByRole("listitem", { name: /^Topic subject/ });
    expect(rows()).toHaveLength(INTERESTS_SHOWN);
    const all = screen.getByRole("button", { name: "Show all 63" });
    expect(all.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(all);
    expect(rows()).toHaveLength(63);
    fireEvent.click(screen.getByRole("button", { name: "Show the 10 strongest" }));
    expect(rows()).toHaveLength(INTERESTS_SHOWN);
    // The five steps, from a weight of -1 to 1.
    expect([-1, -0.8, -0.5, -0.1, 0, 0.2, 0.5, 0.74, 0.75, 1].map(interestLevel)).toEqual([
      1, 1, 2, 3, 3, 3, 4, 4, 5, 5,
    ]);
    // As much less reads as far from the middle as as much more, at the halves too.
    for (const weight of [0.1, 0.24, 0.25, 0.5, 0.74, 0.75, 1])
      expect(interestLevel(-weight) - 3, String(weight)).toBe(3 - interestLevel(weight));
    expect([-0.75, -0.25, 0.25, 0.75].map(interestLevel)).toEqual([1, 2, 4, 5]);
  });
});
