// @vitest-environment jsdom
/**
 * Ways to sign in, in Membership (milestone 19, criterion 9): the account's passkeys, one more,
 * and one fewer while another remains. The API's side is tested in
 * apps/api/test/sign-in-ways.test.ts.
 */
import type { SignInWays } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { SignInWaysSection } from "./SignInWays";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const me = { id: "u2", name: "Ada", admin: false };
const AT = Date.UTC(2026, 11, 1, 12);
const first = { id: "pk1", createdAt: AT, lastUsedAt: AT + 86_400_000, synced: true };
const second = { id: "pk2", createdAt: AT + 2 * 86_400_000, lastUsedAt: null, synced: false };
const both: SignInWays = { passkeys: [first, second] };
const AGAIN = "Use your passkey again to change the ways you sign in.";
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const withWays = (ways: SignInWays, over: object = {}) => ({
  ...emptyApi(),
  me: vi.fn(async () => me),
  signInWays: vi.fn(async () => ways),
  ...over,
});

describe("Ways to sign in", () => {
  it("lists the passkeys, where each is kept and when it last signed in", async () => {
    render(<SignInWaysSection api={withWays(both)} />);
    const rows = (await screen.findAllByRole("listitem")).map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Passkey 1, made on");
    expect(rows[0]).toContain("In a passkey manager, last used on");
    expect(rows[1]).toContain("Passkey 2, made on");
    expect(rows[1]).toContain("On one device, not used yet");
  });

  it("offers no way to remove the only passkey, and says why", async () => {
    render(<SignInWaysSection api={withWays({ passkeys: [first] })} />);
    expect(await screen.findByText(/your only way to sign in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a passkey" })).toBeTruthy();
  });

  it("adds a passkey and lists it", async () => {
    const addPasskey = vi.fn(async () => both);
    const api = withWays({ passkeys: [first] }, { addPasskey });
    render(<SignInWaysSection api={api} />);
    await screen.findByText(/your only way to sign in/);
    await press("Add a passkey");
    expect((await screen.findByRole("status")).textContent).toBe("The new passkey is added.");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(api.signIn).not.toHaveBeenCalled();
  });

  it("asks for a passkey first when the last check is older, then makes the change", async () => {
    const addPasskey = vi
      .fn<() => Promise<SignInWays>>()
      .mockRejectedValueOnce(new ApiError(403, AGAIN))
      .mockResolvedValue(both);
    const signIn = vi.fn(async () => me);
    render(<SignInWaysSection api={withWays({ passkeys: [first] }, { addPasskey, signIn })} />);
    await screen.findByText(/your only way to sign in/);
    await press("Add a passkey");
    await waitFor(() => expect(addPasskey).toHaveBeenCalledTimes(2));
    // The passkey is asked to check who is using it, not only that someone is there.
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith({ verifyUser: true });
    expect(await screen.findByRole("status")).toBeTruthy();
  });

  it("changes nothing when the passkey used was another account's, and loads the page again", async () => {
    const removePasskey = vi.fn(async () => {
      throw new ApiError(403, AGAIN);
    });
    const signIn = vi.fn(async () => ({ id: "u9", name: "Bo", admin: false }));
    const reload = vi.fn();
    render(<SignInWaysSection api={withWays(both, { removePasskey, signIn })} reload={reload} />);
    await screen.findAllByRole("listitem");
    await press(/^Remove passkey 2/);
    await press("Remove passkey 2");
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(removePasskey).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks before it removes a passkey, and removes nothing when the answer is to keep it", async () => {
    const removePasskey = vi.fn(async () => ({ passkeys: [first] }));
    render(<SignInWaysSection api={withWays(both, { removePasskey })} />);
    await screen.findAllByRole("listitem");
    await press(/^Remove passkey 2/);
    expect(screen.getByText(/Remove it\? .* your other devices are signed out/)).toBeTruthy();
    // The keyboard is on the answer that changes nothing, and goes back to the row's button.
    expect(document.activeElement?.textContent).toBe("Keep it");
    await press("Keep it");
    expect(removePasskey).not.toHaveBeenCalled();
    expect(screen.queryByText(/Remove it\?/)).toBeNull();
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Remove passkey 2/);

    await press(/^Remove passkey 2/);
    await press("Remove passkey 2");
    expect(removePasskey).toHaveBeenCalledWith("pk2");
    expect((await screen.findByRole("status")).textContent).toContain("removed");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("shows the API's words when a change is refused", async () => {
    const removePasskey = vi.fn(async () => {
      throw new ApiError(409, "This is the only way to sign in to your account.");
    });
    render(<SignInWaysSection api={withWays(both, { removePasskey })} />);
    await screen.findAllByRole("listitem");
    await press(/^Remove passkey 1/);
    await press("Remove passkey 1");
    expect((await screen.findByRole("alert")).textContent).toContain("only way to sign in");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("says what gets the member back in after losing every passkey", async () => {
    const confirmed = { email: "ada@example.test", verified: true, pending: null };
    const view = render(
      <SignInWaysSection api={withWays(both, { accountEmail: vi.fn(async () => confirmed) })} />,
    );
    expect(
      await screen.findByText(/a link sent to ada@example.test gets you back in/),
    ).toBeTruthy();
    expect(screen.getByText(/A notice goes to your e-mail address/)).toBeTruthy();
    view.unmount();

    // No confirmed address: nothing gets them back in, and the section says so.
    const unconfirmed = { email: "ada@example.test", verified: false, pending: null };
    const second = render(
      <SignInWaysSection api={withWays(both, { accountEmail: vi.fn(async () => unconfirmed) })} />,
    );
    expect(await screen.findByText(/no confirmed e-mail address/)).toBeTruthy();
    expect(screen.queryByText(/A notice goes to your e-mail address/)).toBeNull();
    second.unmount();

    // The admin's account is not given back by e-mail, whatever its address.
    render(
      <SignInWaysSection
        api={withWays(both, {
          me: vi.fn(async () => ({ ...me, admin: true })),
          accountEmail: vi.fn(async () => confirmed),
        })}
      />,
    );
    expect(await screen.findByText(/no link by e-mail gets you back into it/)).toBeTruthy();
  });
});
