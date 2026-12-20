import type { Activity, Interest, Membership } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ActivityPage } from "./Librarian";
import { MembershipPage } from "./Membership";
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
  summary: "Moved “Forgotten essay” to the Stacks",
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
    expect(await screen.findByText("Moved “Forgotten essay” to the Stacks")).toBeTruthy();
    expect(screen.getByText(/Untouched for 90 days/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Undo: Moved “Forgotten essay” to the Stacks" }),
    );
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(undo).toHaveBeenCalledWith("x1");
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
    fireEvent.click(screen.getByRole("button", { name: "Periodicals" }));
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

describe("the activity log by day", () => {
  it("gives a day a label, a change its time, and folds a day's revisions of one page (#369)", async () => {
    const day = new Date(2026, 5, 3);
    const hour = (h: number, m = 0) => new Date(2026, 5, 3, h, m).getTime();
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

describe("Membership", () => {
  it("saves only when something changed, and lists the shortcuts", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership: vi.fn(async () => membership({ notes: "Short answers." })),
    };
    render(<MembershipPage api={api} />);
    const save = (await screen.findByRole("button", { name: "Save" })) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByText("All changes saved")).toBeTruthy());
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Notes to the Librarian"), {
      target: { value: "Short answers." },
    });
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toBeTruthy();
    await waitFor(() => expect(save.disabled).toBe(true));
    const contents = screen.getByRole("navigation", { name: "Membership sections" });
    expect(within(contents).getByRole("link", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.getByText("Open the focused row")).toBeTruthy();
    // Periodicals' keys are listed too (epic #152).
    expect(screen.getByRole("heading", { name: "In Periodicals" })).toBeTruthy();
    expect(screen.getByText("Check for new entries")).toBeTruthy();
  });

  it("edits settings, Notes to the Librarian and connector account settings", async () => {
    const updateMembership = vi.fn(async () => membership({ notes: "Prefer primary sources." }));
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} />);
    const interests = await screen.findByLabelText(/Interests/);
    expect((interests as HTMLTextAreaElement).value).toBe("distributed systems");
    fireEvent.change(interests, { target: { value: "distributed systems\nlinguistics" } });
    fireEvent.change(screen.getByLabelText(/Exclusions/), { target: { value: "sponsored" } });
    fireEvent.change(screen.getByLabelText(/How bold/), { target: { value: "cautious" } });
    fireEvent.change(screen.getByLabelText("Notes to the Librarian"), {
      target: { value: "Prefer primary sources." },
    });
    fireEvent.change(screen.getByLabelText(/Forwarding address/), {
      target: { value: "me@in.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(updateMembership).toHaveBeenCalledWith({
      settings: {
        interests: ["distributed systems", "linguistics"],
        exclusions: ["sponsored"],
        boldness: "cautious",
        bulletinFrequency: "daily",
        pushNotifications: false,
        recall: true,
        connectors: { newsletter: { address: "me@in.example" } },
        publicist: { formats: ["x", "linkedin", "article"], pitchesPerWeek: 3, notes: "" },
      },
      notes: "Prefer primary sources.",
    });
  });

  it("says in one line that the Librarian is resting, with no amount and no budget", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership({ rest: { until: Date.UTC(2027, 0, 1) } })),
    };
    const { container } = render(<MembershipPage api={api} />);
    const note = await screen.findByRole("note");
    expect(note.textContent).toMatch(
      /^The Librarian is resting until .*1.*\. Saving, reading and search go on as always\.$/,
    );
    // Fair use is the admin's to see (decision 840): no section, field or figure of it here.
    expect(screen.queryByLabelText(/budget/i)).toBeNull();
    expect(container.textContent).not.toMatch(/budget|allowance|€|EUR|\d\s?%/i);
  });

  it("shows no line about resting while the Librarian works", async () => {
    const api: Api = { ...emptyApi(), membership: vi.fn(async () => membership()) };
    render(<MembershipPage api={api} />);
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
    render(<MembershipPage api={api} />);
    const line = await screen.findByRole("listitem", { name: "Topic crypto" });
    expect(within(line).getByText(/learned from 4 signals/)).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: "Less" }));
    await waitFor(() => expect(correctInterest).toHaveBeenCalledWith("topic", "crypto", -1));
    const corrected = await screen.findByRole("listitem", { name: "Topic crypto" });
    await waitFor(() => expect(within(corrected).getByText("set by you")).toBeTruthy());
  });
});
