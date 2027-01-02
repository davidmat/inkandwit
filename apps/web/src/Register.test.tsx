// @vitest-environment jsdom
/**
 * The page an invite link opens (docs/accounts.md): a new account with its name, or a new passkey
 * for the account the link names, as a recovery link does (milestone 19, criterion 10). The API's
 * side is tested in apps/api/test/auth.test.ts and recovery.test.ts.
 */
import { ACCOUNT_NAME_MAX } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { Register } from "./Register";
import { PRIVACY, TERMS } from "./Terms";
import { emptyApi } from "./testing";

afterEach(cleanup);

const me = { id: "u2", name: "Ada", admin: false };
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("Register", () => {
  it("makes a new account with the name typed, and tells the shell the visitor is signed in", async () => {
    const inviteLink = vi.fn(async () => ({ account: null }));
    const register = vi.fn(async () => me);
    const onDone = vi.fn();
    const signedIn = vi.fn();
    window.addEventListener("library:signed-in", signedIn);
    render(
      <Register api={{ ...emptyApi(), inviteLink, register }} hash="#invite=abc" onDone={onDone} />,
    );
    fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: " David " } });
    // The terms are named before the account is made, with the privacy policy beside them.
    expect(screen.getByRole("link", { name: "terms of use" }).getAttribute("href")).toBe(TERMS);
    // And the age an account asks for (decision 968).
    expect(screen.getByText(/You must be 18 or older/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "privacy policy" }).getAttribute("href")).toBe(PRIVACY);
    await press("Create passkey");
    window.removeEventListener("library:signed-in", signedIn);
    expect(inviteLink).toHaveBeenCalledWith("abc");
    expect(register).toHaveBeenCalledWith("abc", "David");
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalled();
  });

  it("asks for no name when the link adds a passkey to an account, and says whose", async () => {
    const register = vi.fn(async () => me);
    const onDone = vi.fn();
    render(
      <Register
        api={{ ...emptyApi(), inviteLink: vi.fn(async () => ({ account: "Ada" })), register }}
        hash="#invite=back"
        onDone={onDone}
      />,
    );
    expect((await screen.findByText("Ada")).tagName).toBe("STRONG");
    expect(screen.queryByLabelText("Your name")).toBeNull();
    // Its member agreed when the account was made.
    expect(screen.queryByRole("link", { name: "terms of use" })).toBeNull();
    await press("Create passkey");
    expect(register).toHaveBeenCalledWith("back");
    expect(onDone).toHaveBeenCalled();
  });

  it("says that a used or old link works no more, and where to ask for a new one", async () => {
    const inviteLink = vi.fn(async () => {
      throw new ApiError(403, "This link no longer works. Ask for a new one.");
    });
    const api = { ...emptyApi(), inviteLink };
    render(<Register api={api} hash="#invite=old" onDone={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("no longer works");
    expect(screen.getByRole("link", { name: /new link into your account/ })).toHaveProperty(
      "pathname",
      "/recover",
    );
    expect(screen.getByRole("link", { name: /new link to sign up/ })).toHaveProperty(
      "pathname",
      "/sign-up",
    );
    expect(screen.queryByRole("button", { name: "Create passkey" })).toBeNull();
    expect(api.register).not.toHaveBeenCalled();
  });

  it("offers to try again when the link could not be read, and shows the form then", async () => {
    const inviteLink = vi
      .fn<() => Promise<{ account: null }>>()
      .mockRejectedValueOnce(new Error("The server did not answer. Try again."))
      .mockResolvedValue({ account: null });
    render(<Register api={{ ...emptyApi(), inviteLink }} hash="#invite=abc" onDone={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("did not answer");
    await press("Try again");
    await waitFor(() => expect(screen.getByLabelText("Your name")).toBeTruthy());
    expect(inviteLink).toHaveBeenCalledTimes(2);
  });

  it("asks the API nothing without a link", () => {
    const api = emptyApi();
    render(<Register api={api} hash="" onDone={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("needs the link from an invitation");
    expect(api.inviteLink).not.toHaveBeenCalled();
    // And it leads back to the card (#941).
    expect(screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")).toBe("/");
  });

  it("holds a name to what an account can have (#948)", async () => {
    const api = { ...emptyApi(), inviteLink: vi.fn(async () => ({ account: null })) };
    render(<Register api={api} hash="#invite=abc" onDone={() => {}} />);
    const name = await screen.findByLabelText<HTMLInputElement>("Your name");
    expect(name.maxLength).toBe(ACCOUNT_NAME_MAX);
  });
});
