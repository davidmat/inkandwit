// @vitest-environment jsdom
/**
 * Ways to sign in, in Membership (milestone 19, criterion 9): the account's passkeys, one more,
 * and one fewer while another remains, and the Google account that opens it where that is on.
 * The API's side is tested in apps/api/test/sign-in-ways.test.ts and google.test.ts.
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
const first = {
  id: "pk1",
  createdAt: AT,
  lastUsedAt: AT + 86_400_000,
  synced: true,
  current: true,
};
const second = {
  id: "pk2",
  createdAt: AT + 2 * 86_400_000,
  lastUsedAt: null,
  synced: false,
  current: false,
};
/** An account's ways to sign in: these passkeys and, unless said otherwise, no Google account. */
const ways = (passkeys: SignInWays["passkeys"], more: Partial<SignInWays> = {}): SignInWays => ({
  passkeys,
  google: null,
  googleOffered: false,
  check: "passkey",
  ...more,
});
const both = ways([first, second]);
const GOOGLE = { label: "ada@gmail.test", createdAt: AT + 3 * 86_400_000, lastUsedAt: null };
const AGAIN = "Use your passkey again to change the ways you sign in.";
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const withWays = (held: SignInWays, over: object = {}) => ({
  ...emptyApi(),
  me: vi.fn(async () => me),
  signInWays: vi.fn(async () => held),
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

  it("marks the passkey in use, and says so before it is removed (#947)", async () => {
    render(<SignInWaysSection api={withWays(both)} />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows[0]?.textContent).toContain("You signed in with this one");
    expect(rows[1]?.textContent).not.toContain("You signed in with this one");
    await press(/^Remove passkey 1/);
    expect(screen.getByText(/This is the passkey you are using now\. Remove it\?/)).toBeTruthy();
    await press("Keep it");
    await press(/^Remove passkey 2/);
    expect(screen.queryByText(/you are using now/)).toBeNull();
  });

  it("offers no way to remove the only passkey, and says why", async () => {
    render(<SignInWaysSection api={withWays(ways([first]))} />);
    expect(await screen.findByText(/your only way to sign in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a passkey" })).toBeTruthy();
  });

  it("adds a passkey and lists it", async () => {
    const addPasskey = vi.fn(async () => both);
    const api = withWays(ways([first]), { addPasskey });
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
    render(<SignInWaysSection api={withWays(ways([first]), { addPasskey, signIn })} />);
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
    const removePasskey = vi.fn(async () => ways([first]));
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

describe("Google among the ways to sign in", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("is not mentioned where it is off and the account has none", async () => {
    render(<SignInWaysSection api={withWays(both)} />);
    await screen.findAllByRole("listitem");
    expect(screen.queryByText(/Google/)).toBeNull();
  });

  it("offers to add a Google account, and leaves for Google", async () => {
    const googleStart = vi.fn(async () => "https://accounts.google.com/o/oauth2/v2/auth?state=s");
    const navigate = vi.fn();
    render(
      <SignInWaysSection
        api={withWays(ways([first], { googleOffered: true }), { googleStart })}
        navigate={navigate}
      />,
    );
    await screen.findAllByRole("listitem");
    await press("Add a Google account");
    expect(googleStart).toHaveBeenCalledWith({ purpose: "add" });
    expect(navigate).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=s");
  });

  it("asks for the passkey first when its check is older, then leaves for Google", async () => {
    const googleStart = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new ApiError(403, AGAIN))
      .mockResolvedValue("https://accounts.google.com/again");
    const signIn = vi.fn(async () => me);
    const navigate = vi.fn();
    render(
      <SignInWaysSection
        api={withWays(ways([first], { googleOffered: true }), { googleStart, signIn })}
        navigate={navigate}
      />,
    );
    await screen.findAllByRole("listitem");
    await press("Add a Google account");
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("https://accounts.google.com/again"));
    expect(signIn).toHaveBeenCalledWith({ verifyUser: true });
  });

  it("lists the Google account by the address Google shows, and removes it when asked twice", async () => {
    const removeGoogle = vi.fn(async () => ways([first], { googleOffered: true }));
    render(
      <SignInWaysSection
        api={withWays(ways([first], { google: GOOGLE, googleOffered: true }), { removeGoogle })}
      />,
    );
    const rows = (await screen.findAllByRole("listitem")).map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain("Google account ada@gmail.test, added on");
    expect(rows[1]).toContain("Whoever signs in to it opens your library, not used yet");
    // With a Google account beside it, the one passkey can be removed too.
    expect(screen.getByRole("button", { name: /^Remove passkey 1/ })).toBeTruthy();
    expect(screen.queryByText(/your only way to sign in/)).toBeNull();
    // One Google account an account: no second is offered.
    expect(screen.queryByRole("button", { name: "Add a Google account" })).toBeNull();
    await press("Remove the Google account");
    expect(removeGoogle).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Keep it");
    await press("Remove the Google account");
    expect(removeGoogle).toHaveBeenCalledTimes(1);
    expect((await screen.findByRole("status")).textContent).toContain(
      "The Google account is removed",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Add a Google account" })).toBeTruthy();
  });

  it("asks an account that signs in with Google alone to continue with Google before a change", async () => {
    const addPasskey = vi.fn(async () => {
      throw new ApiError(403, "Continue with Google again to change the ways you sign in.");
    });
    const googleStart = vi.fn(async () => "https://accounts.google.com/check");
    const signIn = vi.fn(async () => me);
    const navigate = vi.fn();
    const alone = ways([], { google: GOOGLE, googleOffered: true, check: "google" });
    render(
      <SignInWaysSection
        api={withWays(alone, { addPasskey, googleStart, signIn })}
        navigate={navigate}
      />,
    );
    expect(await screen.findByText(/^You sign in with Google\./)).toBeTruthy();
    // Its only way in cannot be removed.
    expect(screen.getByText(/your only way to sign in.*Add a passkey first/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(screen.getByText(/You may be asked to continue with Google first/)).toBeTruthy();
    await press("Add a passkey");
    // No passkey is asked for: the account has none. Nothing is changed, and Google is offered.
    expect(signIn).not.toHaveBeenCalled();
    expect(addPasskey).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    await press("Continue with Google");
    expect(googleStart).toHaveBeenCalledWith({ purpose: "check" });
    expect(navigate).toHaveBeenCalledWith("https://accounts.google.com/check");
  });

  it("says what a round trip came to, once, in its own words", async () => {
    for (const [outcome, role, words] of [
      ["added", "status", "Your Google account is added."],
      ["checked", "status", "Confirmed with Google."],
      ["taken", "alert", "already opens another account"],
      ["other", "alert", "not the Google account that opens this account"],
      ["off", "alert", "not available"],
      ["failed", "alert", "did not finish"],
    ] as const) {
      window.history.replaceState(null, "", `/membership?section=account&google=${outcome}`);
      const view = render(<SignInWaysSection api={withWays(both)} />);
      expect((await screen.findByRole(role)).textContent, outcome).toContain(words);
      // The address no longer says it, so a reload does not either, and still names the part.
      expect(window.location.search).toBe("?section=account");
      view.unmount();
    }
    // A word the app does not know is not shown, whatever it is.
    window.history.replaceState(null, "", "/membership?google=%3Cb%3Ehello");
    render(<SignInWaysSection api={withWays(both)} />);
    await screen.findAllByRole("listitem");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
