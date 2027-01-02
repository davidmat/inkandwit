/**
 * Milestone 17 (decision 325): Membership shows what the Librarian knows about the owner, and the
 * owner adds, finishes and forgets memories there.
 */
import type { Membership, OwnerMemory, OwnerMemoryUpdate } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIBRARIAN_RUNS, OWNER_MEMORIES } from "../screens/fixtures";
import type { Api } from "./api";
import { MembershipPage, spoken } from "./Membership";
import { emptyApi } from "./testing";

afterEach(cleanup);

const membership: Membership = {
  settings: {
    interests: [],
    exclusions: [],
    boldness: "balanced",
    bulletinFrequency: "daily",
    pushNotifications: false,
    recall: true,
    connectors: {},
    publicist: { formats: ["article"], pitchesPerWeek: 3, notes: "" },
  },
  rest: null,
  notes: "",
  connectorSections: [],
  updatedAt: null,
};

describe("What the Librarian knows about you", () => {
  it("lists memories with their dates and the owner's words, and acts on them", async () => {
    let memories: OwnerMemory[] = OWNER_MEMORIES.map((m) => ({ ...m }));
    const addMemory = vi.fn(async (body: { kind: OwnerMemory["kind"]; body: string }) => {
      const added = { ...OWNER_MEMORIES[1], ...body, id: "new" } as OwnerMemory;
      memories = [...memories, added];
      return added;
    });
    const updateMemory = vi.fn(async (id: string, body: OwnerMemoryUpdate) => {
      memories = memories.map((m) => (m.id === id ? ({ ...m, ...body } as OwnerMemory) : m));
      return memories.find((m) => m.id === id) as OwnerMemory;
    });
    const deleteMemory = vi.fn(async (id: string) => {
      memories = memories.filter((m) => m.id !== id);
    });
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      memories: vi.fn(async () => ({ memories })),
      addMemory,
      updateMemory,
      deleteMemory,
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    const task = await screen.findByLabelText("Task: Send the tree chapter to the editor.");
    // Days are written out, and an open task past its day says so (decision 510).
    expect(task.textContent).toMatch(/(Due|Overdue since) Dec 18/);
    expect(task.textContent).toContain("You said “send the tree chapter to my editor”");
    expect(screen.getByLabelText("Task: Renew the library card.").textContent).toContain("Done");
    // The list speaks to the owner: "The owner is" reads "You are".
    expect(screen.getByLabelText("Fact: You are writing a book on urban trees.")).toBeTruthy();

    fireEvent.click(
      within(task).getByRole("button", { name: "Done: Send the tree chapter to the editor." }),
    );
    await waitFor(() => expect(updateMemory).toHaveBeenCalledWith("mem3", { state: "done" }));

    // The owner corrects the wording and the date of an event.
    fireEvent.click(
      screen.getByRole("button", { name: "Correct: Talk at the urban forestry meetup in Ghent." }),
    );
    fireEvent.change(screen.getByLabelText("Corrected wording"), {
      target: { value: "Talk at the urban forestry meetup in Bruges." },
    });
    fireEvent.change(screen.getByLabelText("Corrected date"), { target: { value: "2027-01-21" } });
    fireEvent.click(
      within(
        screen.getByRole("form", { name: "Correct: Talk at the urban forestry meetup in Ghent." }),
      ).getByRole("button", { name: "Save" }),
    );
    await waitFor(() =>
      expect(updateMemory).toHaveBeenCalledWith("mem2", {
        body: "Talk at the urban forestry meetup in Bruges.",
        onDate: "2027-01-21",
      }),
    );
    expect(
      await screen.findByLabelText("Event: Talk at the urban forestry meetup in Bruges."),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Forget: You are writing a book on urban trees." }),
    );
    // Its words would be gone for good, so it asks first, with the keyboard on the safe answer.
    expect(screen.getByText("Forget it? It cannot be brought back.")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Keep it");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(deleteMemory).not.toHaveBeenCalled();
    const forget = { name: "Forget: You are writing a book on urban trees." };
    expect(document.activeElement).toBe(screen.getByRole("button", forget));
    fireEvent.click(screen.getByRole("button", forget));
    fireEvent.click(screen.getByRole("button", { name: /^Forget for good/ }));
    await waitFor(() => expect(deleteMemory).toHaveBeenCalledWith("mem1"));
    await waitFor(() =>
      expect(screen.queryByLabelText("Fact: You are writing a book on urban trees.")).toBeNull(),
    );

    fireEvent.change(screen.getByLabelText("Kind of memory"), { target: { value: "event" } });
    fireEvent.change(screen.getByLabelText("What the Librarian should know"), {
      target: { value: "Holiday in Porto" },
    });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-04-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(addMemory).toHaveBeenCalledWith({
        kind: "event",
        body: "Holiday in Porto",
        onDate: "2027-04-02",
      }),
    );
  });
});

describe("the keyboard in what the Librarian knows (#946)", () => {
  it("goes into the field on Correct and back on Cancel, and says what is too short", async () => {
    const updateMemory = vi.fn();
    const addMemory = vi.fn();
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      memories: vi.fn(async () => ({ memories: OWNER_MEMORIES })),
      updateMemory,
      addMemory,
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    const correct = { name: "Correct: You are writing a book on urban trees." };
    fireEvent.click(await screen.findByRole("button", correct));
    const field = screen.getByLabelText<HTMLInputElement>("Corrected wording");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: " a  " } });
    fireEvent.submit(field.form as HTMLFormElement);
    expect(field.validationMessage).toBe("Write at least 3 characters.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", correct));
    const words = screen.getByLabelText<HTMLInputElement>("What the Librarian should know");
    fireEvent.change(words, { target: { value: "ab" } });
    fireEvent.submit(words.form as HTMLFormElement);
    expect(words.validationMessage).toBe("Write at least 3 characters.");
    // The next letter takes the words away.
    fireEvent.change(words, { target: { value: "abc" } });
    expect(words.validity.customError).toBe(false);
    expect(updateMemory).not.toHaveBeenCalled();
    expect(addMemory).not.toHaveBeenCalled();
  });
});

describe("a memory that could not be added", () => {
  it("keeps what was typed and says why (#274)", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      memories: vi.fn(async () => ({ memories: [] })),
      addMemory: vi.fn(async () => {
        throw new Error("The library is offline");
      }),
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    const field = await screen.findByLabelText("What the Librarian should know");
    fireEvent.change(field, { target: { value: "Holiday in Porto" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("The library is offline")).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe("Holiday in Porto");
  });
});

describe("spoken", () => {
  it("turns the Librarian's “the owner” into “you” only where no word can go wrong", () => {
    expect(spoken("The owner is writing a book.")).toBe("You are writing a book.");
    expect(spoken("The owner has two cats.")).toBe("You have two cats.");
    expect(spoken("The owner's editor is Ana.")).toBe("Your editor is Ana.");
    expect(spoken("Send the owner's chapter to the editor.")).toBe(
      "Send your chapter to the editor.",
    );
    expect(spoken("Ana told the owner is late.")).toBe("Ana told the owner is late.");
    // A preposition or a later subject is left alone: the words after it could need changing.
    expect(spoken("Call Ana, who said the owner is late.")).toBe(
      "Call Ana, who said the owner is late.",
    );
    expect(spoken("The editor of the owner is Ana.")).toBe("The editor of the owner is Ana.");
    expect(spoken("A gift for the owner is waiting.")).toBe("A gift for the owner is waiting.");
    // A verb that would need changing is left as the Librarian wrote it, at the start or later.
    expect(spoken("The owner lives in Ghent.")).toBe("The owner lives in Ghent.");
    expect(spoken("Call Ana because the owner lives in Ghent.")).toBe(
      "Call Ana because the owner lives in Ghent.",
    );
  });
});

describe("The Librarian's runs", () => {
  it("shows the month's figures and each run with its day, details and a failed run marked", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      librarianRuns: vi.fn(async () => LIBRARIAN_RUNS),
    };
    render(<MembershipPage api={api} search="?section=runs" />);
    const runs = await screen.findByRole("list", { name: "Latest runs" });
    expect(screen.getByText("The last 30 days")).toBeTruthy();
    const figures = document.querySelector("dl.run-figures");
    expect(figures?.textContent).toContain("48");
    expect(figures?.textContent).toContain("Supported by its sources, 11 sentences to check");
    const rows = within(runs).getAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("4 revisions · 91% supported · 18% rewritten");
    // The day is written the app's way, without seconds (decision 510).
    expect(rows[0]?.textContent).not.toMatch(/\d:\d\d:\d\d/);
    expect(within(rows.at(-1) as HTMLElement).getByText("Failed")).toBeTruthy();
  });

  it("says once that there are no runs yet, with no figures of nothing", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      librarianRuns: vi.fn(async () => ({
        runs: [],
        last30Days: { ...LIBRARIAN_RUNS.last30Days, runs: 0, support: null, unsupported: 0 },
      })),
    };
    render(<MembershipPage api={api} search="?section=runs" />);
    expect(await screen.findByText("No runs yet.")).toBeTruthy();
    // "0 Runs" over "No runs yet." said one thing twice (decision 910).
    expect(screen.queryByText("The last 30 days")).toBeNull();
    expect(document.querySelector("dl.run-figures")).toBeNull();
  });
});

describe("A field that adds something", () => {
  it("says what to write, for the kind that is chosen", async () => {
    const api: Api = {
      ...emptyApi(),
      membership: vi.fn(async () => membership),
      memories: vi.fn(async () => ({ memories: [] })),
    };
    render(<MembershipPage api={api} search="?section=about-you" />);
    const memory = await screen.findByRole("form", { name: "Tell the Librarian" });
    const what = within(memory).getByLabelText("What the Librarian should know");
    expect(what.getAttribute("placeholder")).toBe("About you");
    fireEvent.change(within(memory).getByLabelText("Kind of memory"), {
      target: { value: "task" },
    });
    expect(what.getAttribute("placeholder")).toBe("To do");
    const interest = await screen.findByRole("form", { name: "Correct an interest" });
    const name = within(interest).getByLabelText("Name");
    expect(name.getAttribute("placeholder")).toBe("A topic");
    fireEvent.change(within(interest).getByLabelText("Kind"), { target: { value: "site" } });
    expect(name.getAttribute("placeholder")).toBe("A site's address");
    // The two answers are kept together, so neither stands alone on a phone's second line.
    const answers = within(interest).getByRole("button", { name: "Want less" }).parentElement;
    expect(answers?.className).toBe("settings-add-answers");
    expect(within(answers as HTMLElement).getByRole("button", { name: "Want more" })).toBeTruthy();
  });
});
