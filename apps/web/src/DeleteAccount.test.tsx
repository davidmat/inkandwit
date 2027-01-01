/**
 * Deleting your own account, and keeping it after all (milestone 19, criterion 12). The API's
 * side is tested in apps/api/test/members.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  COULD_NOT_TELL,
  closedPath,
  DeleteAccountSection,
  SIGNED_OUT_BEFORE,
} from "./DeleteAccount";
import { closedDay, Home, KEPT, SignIn } from "./Home";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import * as outbox from "./outbox";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  clearNotices();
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

  const deleting = async (leave: () => Promise<never>, me: () => Promise<typeof member | null>) => {
    const discard = vi.spyOn(outbox, "discard").mockResolvedValue(undefined as never);
    const navigate = vi.fn();
    const asked = vi.fn(me);
    asked.mockResolvedValueOnce(member);
    render(<DeleteAccountSection api={{ ...emptyApi(), me: asked, leave }} navigate={navigate} />);
    fireEvent.change(await screen.findByLabelText(/^Type the name of your account/), {
      target: { value: "Ada" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    });
    const alert = await screen.findByRole("alert");
    expect(navigate).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();
    return alert;
  };

  it("is not done when the session had already ended: nothing here is discarded (#943)", async () => {
    const alert = await deleting(
      async () => {
        throw new ApiError(401, "sign in first");
      },
      async () => null,
    );
    expect(alert.textContent).toBe(`${SIGNED_OUT_BEFORE} Sign in`);
  });

  it("says it cannot tell when the answer was lost and the session is over (#943)", async () => {
    const lost = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect((await deleting(lost, async () => null)).textContent).toBe(`${COULD_NOT_TELL} Sign in`);
    cleanup();
    // Still signed in: it was not deleted, and no way to sign in is offered.
    expect((await deleting(lost, async () => member)).querySelector("a")).toBeNull();
  });

  it("takes the name as it is typed, and says when it is another (#948)", async () => {
    const ways = {
      passkeys: [],
      google: { label: null, createdAt: 1, lastUsedAt: null },
      googleOffered: true,
      check: "google" as const,
    };
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => ({ ...member, name: "ada" })),
      signInWays: vi.fn(async () => ways),
    };
    render(<DeleteAccountSection api={api} />);
    const name = await screen.findByLabelText(/^Type the name of your account, ada/);
    expect(name.getAttribute("autocapitalize")).toBe("none");
    fireEvent.change(name, { target: { value: "ad" } });
    expect(screen.queryByText("That is not the account's name.")).toBeNull();
    fireEvent.change(name, { target: { value: "Ad" } });
    expect(screen.getByText("That is not the account's name.")).toBeTruthy();
    // The way back is the one the member has.
    expect(screen.getByText(/signing in with Google offers to keep the account/)).toBeTruthy();
    expect(screen.queryByText(/with your passkey/)).toBeNull();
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

  it("says in the library that the account is open again, by either way (#948)", async () => {
    const signIn = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(409, TOLD))
      .mockResolvedValueOnce(member);
    const view = render(
      <>
        <SignIn api={{ ...emptyApi(), signIn }} next={null} />
        <Notices />
      </>,
    );
    const press = (name: string) =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    await press("Sign in with a passkey");
    expect(screen.queryByText(KEPT)).toBeNull();
    await press("Keep my account");
    expect(screen.getByText(KEPT)).toBeTruthy();
    view.unmount();
    act(() => clearNotices());

    // With Google the page leaves, and comes back signed in.
    window.history.replaceState(null, "", "/?google=deleted&until=2027-01-18");
    const navigate = vi.fn();
    const googleStart = vi.fn(async () => "https://accounts.google.test/");
    const gone = render(
      <SignIn api={{ ...emptyApi(), googleStart }} next={null} navigate={navigate} />,
    );
    await press("Keep my account");
    expect(navigate).toHaveBeenCalled();
    gone.unmount();
    const home = () => (
      <>
        <Home api={{ ...emptyApi(), me: vi.fn(async () => member) }} />
        <Notices />
      </>
    );
    const back = render(home());
    expect(await screen.findByText(KEPT)).toBeTruthy();
    back.unmount();
    act(() => clearNotices());
    // And not at every later visit.
    render(home());
    await screen.findAllByRole("heading");
    expect(screen.queryByText(KEPT)).toBeNull();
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
