import {
  type Activity,
  BUDGET_MOST_EUR,
  type Interest,
  type Membership,
  MembershipUpdate,
} from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ActivityPage } from "./Librarian";
import { budgetRefused, INTERESTS_SHOWN, interestLevel, MembershipPage } from "./Membership";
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
  budgetEur: 10,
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
  it("has no Save button: a field saves itself, and says so beside its words (#368)", async () => {
    const updateMembership = vi.fn(async () => membership({ notes: "Short answers." }));
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} />);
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
    render(<MembershipPage api={api} />);
    const budget = await screen.findByLabelText(/Monthly budget/);
    // An empty budget is not an amount: nothing is sent, and the field says so.
    fireEvent.change(budget, { target: { value: "" } });
    fireEvent.blur(budget);
    const refused = await screen.findByText(/Not saved: Give the budget as an amount in euros/);
    expect(refused.getAttribute("role")).toBe("alert");
    expect(updateMembership).not.toHaveBeenCalled();
    fireEvent.change(budget, { target: { value: "25" } });
    fireEvent.blur(budget);
    const offline = await screen.findByText(/Not saved: You are offline/);
    expect(offline.getAttribute("role")).toBe("alert");
    expect((budget as HTMLInputElement).value).toBe("25");
    // Another field is saved meanwhile: "Saved" is its own, and the budget still says that it
    // was not saved, and why.
    online = true;
    fireEvent.change(screen.getByLabelText(/How bold/), { target: { value: "cautious" } });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(updateMembership).toHaveBeenLastCalledWith({ settings: { boldness: "cautious" } });
    expect(screen.getByText(/Not saved: You are offline/).getAttribute("role")).toBe("alert");
    const field = budget.closest(".field") as HTMLElement;
    expect(within(field).getByText("Not saved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(updateMembership).toHaveBeenLastCalledWith({ budgetEur: 25 }));
    await waitFor(() => expect(screen.queryByText(/Not saved/)).toBeNull());
    expect(within(field).getByText("Saved")).toBeTruthy();
  });

  it("saves a choice made while the budget is no amount, and says so at the budget alone (#368)", async () => {
    const updateMembership = vi.fn(async () => membership());
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} />);
    const budget = await screen.findByLabelText(/Monthly budget/);
    const bold = screen.getByLabelText(/How bold/);
    // The budget is emptied and, before its field is left, a choice is made: both wait together.
    fireEvent.change(budget, { target: { value: "" } });
    fireEvent.change(bold, { target: { value: "cautious" } });
    await waitFor(() =>
      expect(updateMembership).toHaveBeenCalledWith({ settings: { boldness: "cautious" } }),
    );
    const refused = await screen.findByText(/Not saved: Give the budget as an amount in euros/);
    expect(refused.getAttribute("role")).toBe("alert");
    // The choice was saved and says so; the budget alone says that it was not.
    await waitFor(() =>
      expect(within(bold.closest(".field") as HTMLElement).getByText("Saved")).toBeTruthy(),
    );
    const field = budget.closest(".field") as HTMLElement;
    expect(within(field).getByText("Not saved")).toBeTruthy();
    // Asked again with the budget still empty, nothing more is sent, and it says the same.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(screen.getByText(/Not saved: Give the budget as an amount in euros/)).toBeTruthy();
    expect(updateMembership).toHaveBeenCalledTimes(1);
    // Put right, it goes by itself.
    fireEvent.change(budget, { target: { value: "25" } });
    fireEvent.blur(budget);
    await waitFor(() => expect(updateMembership).toHaveBeenLastCalledWith({ budgetEur: 25 }));
    await waitFor(() => expect(screen.queryByText(/Not saved/)).toBeNull());
  });

  it("refuses a budget the API would not take, in the page's own words (#368)", async () => {
    expect(budgetRefused("")).toBe("Give the budget as an amount in euros.");
    expect(budgetRefused("  ")).toBe("Give the budget as an amount in euros.");
    expect(budgetRefused("-1")).toBe("Give the budget as an amount in euros.");
    expect(budgetRefused("ten")).toBe("Give the budget as an amount in euros.");
    expect(budgetRefused("10000.01")).toBe("The budget can be 10,000 euros a month at most.");
    // Any amount up to the most, cents and all, is one.
    for (const amount of ["0", "12.30", "25", "10000"]) expect(budgetRefused(amount)).toBeNull();
    // The page's limit is the API's own.
    expect(MembershipUpdate.safeParse({ budgetEur: BUDGET_MOST_EUR }).success).toBe(true);
    expect(MembershipUpdate.safeParse({ budgetEur: BUDGET_MOST_EUR + 0.01 }).success).toBe(false);

    const updateMembership = vi.fn(async () => membership());
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership()),
      updateMembership,
    };
    render(<MembershipPage api={api} />);
    const budget = await screen.findByLabelText(/Monthly budget/);
    expect(budget.getAttribute("max")).toBe(String(BUDGET_MOST_EUR));
    fireEvent.change(budget, { target: { value: "20000" } });
    fireEvent.blur(budget);
    const refused = await screen.findByText(/Not saved: The budget can be 10,000 euros a month/);
    expect(refused.getAttribute("role")).toBe("alert");
    expect(updateMembership).not.toHaveBeenCalled();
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
    render(<MembershipPage api={api} />);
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
