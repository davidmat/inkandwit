/**
 * The account's e-mail address and a member's invitations in Membership, and the page a
 * confirmation link leads to (milestone 19, criteria 6 and 7). The API's side is tested in
 * apps/api/test/account-email.test.ts and invitations.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmailSection } from "./AccountEmail";
import { ApiError } from "./api";
import { ConfirmEmail, tokenFrom } from "./ConfirmEmail";
import { InvitationsSection } from "./Invitations";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const me = { id: "u2", name: "Ada", admin: false };
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("the e-mail address in Membership", () => {
  it("still holds the address typed when the page comes back from Google (#948)", async () => {
    const google = { passkeys: [], google: null, googleOffered: true, check: "google" as const };
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => me),
      signInWays: vi.fn(async () => google),
      changeEmail: vi.fn(async () => {
        throw new ApiError(403, "Continue with Google again.");
      }),
      googleStart: vi.fn(async () => "https://accounts.google.test/"),
    };
    const navigate = vi.fn();
    const { unmount } = render(<EmailSection api={api} navigate={navigate} />);
    await screen.findByText(/has no e-mail address yet/);
    type("Your e-mail address", "ada@new.example");
    await press("Send confirmation link");
    await press("Continue with Google");
    expect(navigate).toHaveBeenCalledWith("https://accounts.google.test/");
    unmount();
    const back = render(<EmailSection api={api} />);
    const field = () => screen.getByLabelText<HTMLInputElement>("Your e-mail address").value;
    await screen.findByText(/has no e-mail address yet/);
    expect(field()).toBe("ada@new.example");
    // Once: a later visit begins empty.
    back.unmount();
    render(<EmailSection api={api} />);
    await screen.findByText(/has no e-mail address yet/);
    expect(field()).toBe("");
  });

  it("shows the address and sends a confirmation link to a new one, which changes nothing yet", async () => {
    const changeEmail = vi.fn(async (email: string) => ({
      email: "ada@old.example",
      verified: true,
      pending: email,
    }));
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => me),
      accountEmail: vi.fn(async () => ({
        email: "ada@old.example",
        verified: true,
        pending: null,
      })),
      changeEmail,
    };
    render(<EmailSection api={api} />);
    expect(await screen.findByText("ada@old.example")).toBeTruthy();
    expect(screen.getByText("Confirmed")).toBeTruthy();
    const send = screen.getByRole("button", {
      name: "Send confirmation link",
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    type("A new address", " ada@new.example ");
    await press("Send confirmation link");
    expect(changeEmail).toHaveBeenCalledWith("ada@new.example");
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("A confirmation link is on its way to ada@new.example.");
    expect(status.textContent).toContain("Until then your address stays as it is.");
    // The address shown is still the one the account has.
    expect(screen.getByText("ada@old.example")).toBeTruthy();
    expect(api.signIn).not.toHaveBeenCalled();
  });

  it("names only the check this account is asked for: its passkey, or Google (#500)", async () => {
    const account = vi.fn(async () => ({
      email: "ada@old.example",
      verified: true,
      pending: null,
    }));
    const { unmount } = render(<EmailSection api={{ ...emptyApi(), accountEmail: account }} />);
    expect(await screen.findByText(/You may be asked for your passkey first\./)).toBeTruthy();
    expect(screen.queryByText(/Google/)).toBeNull();
    unmount();

    const google = {
      ...emptyApi(),
      accountEmail: account,
      signInWays: vi.fn(async () => ({
        passkeys: [],
        google: { label: "ada@gmail.example", createdAt: 1, lastUsedAt: null },
        googleOffered: true,
        check: "google" as const,
      })),
    };
    render(<EmailSection api={google} />);
    expect(
      await screen.findByText(/You may be asked to continue with Google first\./),
    ).toBeTruthy();
    expect(screen.queryByText(/passkey/)).toBeNull();
  });

  it("asks for the passkey first when the session is older, then sends the link", async () => {
    const changeEmail = vi
      .fn<(email: string) => Promise<{ email: null; verified: false; pending: string }>>()
      .mockRejectedValueOnce(
        new ApiError(403, "Use your passkey again to change your e-mail address."),
      )
      .mockImplementation(async (email) => ({ email: null, verified: false, pending: email }));
    const signIn = vi.fn(async () => me);
    const api = { ...emptyApi(), me: vi.fn(async () => me), changeEmail, signIn };
    render(<EmailSection api={api} />);
    expect(await screen.findByText("Your account has no e-mail address yet.")).toBeTruthy();
    type("Your e-mail address", "ada@example.test");
    await press("Send confirmation link");
    await waitFor(() => expect(changeEmail).toHaveBeenCalledTimes(2));
    // The passkey is asked to check who is using it, not only that someone is there.
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith({ verifyUser: true });
    expect((await screen.findByRole("status")).textContent).toContain("ada@example.test");
  });

  it("says so when the passkey could not check who is using it, and sends nothing", async () => {
    const changeEmail = vi.fn(async () => {
      throw new ApiError(403, "Use your passkey again to change your e-mail address.");
    });
    const refused =
      "This passkey did not check who you are. Use one that asks for your fingerprint, your face or a PIN.";
    const signIn = vi.fn(async () => {
      throw new ApiError(401, refused);
    });
    const api = { ...emptyApi(), me: vi.fn(async () => me), changeEmail, signIn };
    render(<EmailSection api={api} />);
    await screen.findByText("Your account has no e-mail address yet.");
    type("Your e-mail address", "ada@example.test");
    await press("Send confirmation link");
    expect((await screen.findByRole("alert")).textContent).toBe(refused);
    expect(changeEmail).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the passkey used was another account's", async () => {
    const reload = vi.fn();
    const changeEmail = vi.fn(async () => {
      throw new ApiError(403, "Use your passkey again to change your e-mail address.");
    });
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => me),
      changeEmail,
      signIn: vi.fn(async () => ({ id: "someone-else", name: "Bo", admin: false })),
    };
    render(<EmailSection api={api} reload={reload} />);
    await screen.findByText("Your account has no e-mail address yet.");
    type("Your e-mail address", "ada@example.test");
    await press("Send confirmation link");
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(changeEmail).toHaveBeenCalledTimes(1);
  });

  it("offers to confirm an address that was never confirmed, and says why a link was not sent", async () => {
    const changeEmail = vi.fn(async () => {
      throw new ApiError(503, "The confirmation link could not be sent just now. Try again later.");
    });
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => me),
      accountEmail: vi.fn(async () => ({
        email: "ada@example.test",
        verified: false,
        pending: null,
      })),
      changeEmail,
    };
    render(<EmailSection api={api} />);
    expect(await screen.findByText("Not confirmed yet")).toBeTruthy();
    await press("Send a confirmation link to this address");
    expect(changeEmail).toHaveBeenCalledWith("ada@example.test");
    expect((await screen.findByRole("alert")).textContent).toContain("could not be sent");
  });
});

describe("invitations in Membership", () => {
  const open = {
    id: "i1",
    email: "sam@example.test",
    createdAt: Date.UTC(2026, 11, 1),
    expiresAt: Date.UTC(2026, 11, 15),
    state: "open" as const,
  };

  it("says how many are left, sends one and lists it with a way to withdraw it", async () => {
    const sendInvite = vi.fn(async () => ({ invites: [open], left: 1 }));
    const withdrawInvite = vi.fn(async () => ({
      invites: [{ ...open, state: "withdrawn" as const }],
      left: 2,
    }));
    const api = {
      ...emptyApi(),
      myInvites: vi.fn(async () => ({ invites: [], left: 2 })),
      sendInvite,
      withdrawInvite,
    };
    render(<InvitationsSection api={api} />);
    expect(await screen.findByText("You have 2 invitations left.")).toBeTruthy();
    type("E-mail address of the person you invite", " sam@example.test ");
    await press("Send invitation");
    expect(sendInvite).toHaveBeenCalledWith("sam@example.test");
    expect((await screen.findByRole("status")).textContent).toBe(
      "An invitation is on its way to sam@example.test.",
    );
    expect(screen.getByText("You have 1 invitation left.")).toBeTruthy();
    expect(screen.getByText(/^Open until/)).toBeTruthy();

    await press("Withdraw the invitation to sam@example.test");
    expect(withdrawInvite).toHaveBeenCalledWith("i1");
    expect(await screen.findByText("Withdrawn, and back with you")).toBeTruthy();
    expect(screen.getByText("You have 2 invitations left.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Withdraw/ })).toBeNull();
  });

  it("offers no form when none are left, and says why one was not sent", async () => {
    const api = {
      ...emptyApi(),
      myInvites: vi.fn(async () => ({ invites: [{ ...open, state: "used" as const }], left: 0 })),
    };
    const { unmount } = render(<InvitationsSection api={api} />);
    expect(await screen.findByText("You have no invitations to give.")).toBeTruthy();
    expect(screen.getByText("Joined")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send invitation" })).toBeNull();
    unmount();

    const refused = {
      ...emptyApi(),
      myInvites: vi.fn(async () => ({ invites: [], left: 1 })),
      sendInvite: vi.fn(async () => {
        throw new ApiError(409, "You have already invited this address.");
      }),
    };
    render(<InvitationsSection api={refused} />);
    await screen.findByText("You have 1 invitation left.");
    type("E-mail address of the person you invite", "sam@example.test");
    await press("Send invitation");
    expect((await screen.findByRole("alert")).textContent).toContain("already invited");
    // What was typed is still there to correct.
    expect(
      (screen.getByLabelText("E-mail address of the person you invite") as HTMLInputElement).value,
    ).toBe("sam@example.test");
  });
});

describe("the page a confirmation link leads to", () => {
  it("reads the token from the link's fragment", () => {
    expect(tokenFrom("#token=abc_DEF-123")).toBe("abc_DEF-123");
    expect(tokenFrom("")).toBeNull();
    expect(tokenFrom("#invite=abc")).toBeNull();
  });

  it("confirms nothing until its button is pressed, then says which address the account has", async () => {
    const confirmEmail = vi.fn(async () => ({ email: "ada@new.example" }));
    render(<ConfirmEmail api={{ ...emptyApi(), confirmEmail }} hash="#token=abc_DEF-123" />);
    expect(confirmEmail).not.toHaveBeenCalled();
    await press("Confirm this address");
    expect(confirmEmail).toHaveBeenCalledWith("abc_DEF-123");
    expect((await screen.findByRole("status")).textContent).toBe(
      "Your account's e-mail address is now ada@new.example.",
    );
  });

  it("says when the link is no longer valid, and when there is no link at all", async () => {
    const confirmEmail = vi.fn(async () => {
      throw new ApiError(400, "This link is not valid any more.");
    });
    const { unmount } = render(
      <ConfirmEmail api={{ ...emptyApi(), confirmEmail }} hash="#token=old" />,
    );
    await press("Confirm this address");
    expect((await screen.findByRole("alert")).textContent).toContain("not valid any more");
    unmount();
    render(<ConfirmEmail api={emptyApi()} hash="" />);
    expect(screen.getByText("There is nothing to confirm here.")).toBeTruthy();
  });
});
