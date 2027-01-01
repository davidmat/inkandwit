/**
 * Membership's page as a whole: which parts wait for the settings (#944), and the limits of the
 * fields that save themselves (#939).
 */
import {
  LIBRARIAN_NOTES_MAX,
  type Membership,
  PUBLICIST_NOTES_MAX,
  SETTINGS_LINES_MAX,
} from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMBERSHIP } from "../screens/fixtures";
import { type Api, ApiError } from "./api";
import { MembershipPage, type PartId } from "./Membership";
import { OFFLINE_MESSAGE } from "./offline-rules";
import { emptyApi } from "./testing";

afterEach(cleanup);

const open = (part: PartId, over: Partial<Api> = {}) => {
  const updateMembership = vi.fn(async () => MEMBERSHIP);
  const api: Api = {
    ...emptyApi(),
    membership: vi.fn(async (): Promise<Membership> => MEMBERSHIP),
    updateMembership,
    ...over,
  };
  render(<MembershipPage api={api} search={`?section=${part}`} />);
  return updateMembership;
};

describe("the limits of Membership's fields (#939)", () => {
  it("says which line is too long and sends nothing of it, while a box beside it is saved", async () => {
    const saved = open("librarian");
    const interests = await screen.findByLabelText("Interests (one per line)");
    const long = "x".repeat(101);
    fireEvent.change(interests, { target: { value: `trees\n\n${long}` } });
    fireEvent.click(screen.getByLabelText(/Recall cards/));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(saved).toHaveBeenCalledWith({ settings: { recall: false } });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Not saved: Line 3 is longer than 100 characters.");
    expect(alert.textContent).toContain("Notes to the Librarian");
    // Made shorter, it is saved and the words go.
    fireEvent.change(interests, { target: { value: "trees\n\nmoss" } });
    fireEvent.blur(interests);
    await waitFor(() =>
      expect(saved).toHaveBeenLastCalledWith({ settings: { interests: ["trees", "moss"] } }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says that a list has too many lines", async () => {
    const saved = open("librarian");
    const exclusions = await screen.findByLabelText(/^Exclusions/);
    const many = Array.from({ length: SETTINGS_LINES_MAX + 1 }, (_, i) => `site ${i}`);
    fireEvent.change(exclusions, { target: { value: many.join("\n") } });
    fireEvent.blur(exclusions);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "At most 50 lines, and there are 51.",
    );
    expect(saved).not.toHaveBeenCalled();
  });

  it("holds the notes to what the API takes", async () => {
    open("librarian");
    const notes = await screen.findByLabelText<HTMLTextAreaElement>("Notes to the Librarian");
    expect(notes.maxLength).toBe(LIBRARIAN_NOTES_MAX);
    cleanup();
    open("publicist");
    const publicist = await screen.findByLabelText<HTMLTextAreaElement>("Notes to the Publicist");
    expect(publicist.maxLength).toBe(PUBLICIST_NOTES_MAX);
  });
});

describe("the parts that need no settings (#944)", () => {
  const away = {
    membership: vi.fn(async () => {
      throw new ApiError(503, OFFLINE_MESSAGE);
    }),
  };

  it("opens them when the settings could not be read", async () => {
    for (const [part, heading] of [
      ["account", "Delete your account"],
      ["data", "Download everything"],
      ["invitations", "Invitations"],
      ["device", "This device"],
    ] as const) {
      open(part, away);
      expect(await screen.findByRole("heading", { name: heading }), part).toBeTruthy();
      cleanup();
    }
    // The Librarian's own part says why it is not there.
    open("librarian", away);
    expect(await screen.findByText(OFFLINE_MESSAGE)).toBeTruthy();
    expect(screen.queryByLabelText("Notes to the Librarian")).toBeNull();
  });
});
