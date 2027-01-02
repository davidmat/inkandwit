/**
 * Deleting your own account, and keeping it after all (milestone 19, criterion 12). The API's
 * side is tested in apps/api/test/members.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { closedPath, DeleteAccountSection } from "./DeleteAccount";
import { closedDay, SignIn } from "./Home";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const REMOVAL = Date.UTC(2027, 0, 18, 16, 30);
const member = { id: "u2", name: "Ada", admin: false };

describe("deleting your account", () => {
  it("asks for the account's name, closes the account and lands on the welcome screen", async () => {
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => member),
      leave: vi.fn(async () => ({ removalAt: REMOVAL })),
    };
    render(<DeleteAccountSection api={api} navigate={navigate} />);
    const name = await screen.findByLabelText("Type the name of your account, Ada, to delete it");
    const button = screen.getByRole("button", { name: "Delete my account" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "ada" } });
    expect(button.disabled).toBe(true);
    fireEvent.change(name, { target: { value: " Ada " } });
    expect(button.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/?closed=2027-01-18"));
    expect(api.leave).toHaveBeenCalledWith(" Ada ");
    // The account is closed by the deletion itself, not by a sign-out beside it.
    expect(api.signOut).not.toHaveBeenCalled();
  });

  it("stays signed in and says why when the API refuses", async () => {
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => member),
      leave: vi.fn(async () => {
        throw new ApiError(409, "This account is already closed.");
      }),
    };
    render(<DeleteAccountSection api={api} navigate={navigate} />);
    fireEvent.change(await screen.findByLabelText(/^Type the name of your account/), {
      target: { value: "Ada" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe("This account is already closed.");
    expect(navigate).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Delete my account" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("is not offered to an admin", async () => {
    const api = { ...emptyApi(), me: vi.fn(async () => ({ ...member, admin: true })) };
    render(<DeleteAccountSection api={api} />);
    expect(await screen.findByText(/so it cannot be deleted\s+here/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete my account" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("names the day in the address it lands on, or none when the answer was lost", () => {
    expect(closedPath(REMOVAL)).toBe("/?closed=2027-01-18");
    expect(closedPath(null)).toBe("/");
    expect(closedDay("?closed=2027-01-18")).toMatch(/2027/);
    expect(closedDay("?closed=soon")).toBeNull();
    expect(closedDay("?closed=2027-13-45")).toBeNull();
    expect(closedDay("")).toBeNull();
  });
});

describe("keeping a deleted account", () => {
  const TOLD =
    "You deleted this account. It will be gone for good on 18 January 2027. Until then you can keep it.";

  it("says until when on the welcome screen after deleting", () => {
    window.history.replaceState(null, "", "/?closed=2027-01-18");
    render(<SignIn api={emptyApi()} next={null} />);
    expect(
      screen.getByText(/^Your account is closed and will be deleted for good on /),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in with a passkey" })).toBeTruthy();
  });

  it("offers to keep it once the passkey is accepted, and signs in when the member says so", async () => {
    const onSignedIn = vi.fn();
    const signIn = vi.fn(async (options?: { keepAccount?: boolean }) => {
      if (!options?.keepAccount) throw new ApiError(409, TOLD);
      return member;
    });
    render(<SignIn api={{ ...emptyApi(), signIn }} next={null} onSignedIn={onSignedIn} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    });
    expect((await screen.findByRole("status")).textContent).toBe(TOLD);
    // Signing in alone kept nothing.
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Sign in with a passkey" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep my account" }));
    });
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(member));
    expect(signIn).toHaveBeenLastCalledWith({ keepAccount: true });
  });

  it("shows any other refusal as it is, with no offer", async () => {
    const signIn = vi.fn(async () => {
      throw new ApiError(403, "This account is paused. Get help at inkandwit.app/support.");
    });
    render(<SignIn api={{ ...emptyApi(), signIn }} next={null} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This account is paused. Get help at inkandwit.app/support.",
    );
    expect(screen.queryByRole("button", { name: "Keep my account" })).toBeNull();
  });
});
