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
  it("loads the next page once for a double click on More (#275)", async () => {
    const activityPage = vi.fn(async (before?: string) =>
      before
        ? { activities: [activity({ id: "x2", summary: "Older one" })], next: null }
        : { activities: [activity({})], next: "x1" },
    );
    const api: Api = { ...emptyApi(), activity: activityPage };
    render(<ActivityPage api={api} />);
    const more = await screen.findByRole("button", { name: "More" });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(await screen.findByText("Older one")).toBeTruthy();
    expect(activityPage.mock.calls.filter(([before]) => before)).toHaveLength(1);
    expect(screen.getAllByText("Older one")).toHaveLength(1);
  });
});

describe("the activity log's filters", () => {
  it("shows one role's changes with the role chips", async () => {
    const api: Api = {
      ...emptyApi(),
      activity: vi.fn(async () => ({
        activities: [
          activity({ id: "l1", summary: "Archived one" }),
          activity({ id: "p1", role: "publicist", summary: "Pitched one" }),
        ],
        next: null,
      })),
    };
    render(<ActivityPage api={api} />);
    expect(await screen.findByText("Pitched one")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Publicist" }));
    expect(screen.queryByText("Archived one")).toBeNull();
    expect(screen.getByText("Pitched one")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    expect(screen.getByText("Archived one")).toBeTruthy();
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
      budgetEur: 10,
      notes: "Prefer primary sources.",
    });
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
