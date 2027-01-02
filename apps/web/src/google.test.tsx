// @vitest-environment jsdom
/**
 * Signing in with Google, in the web app (milestone 19, criterion 9; decision 816): the sign-in
 * card, the invite page and the e-mail address's check. Membership's own part is in
 * SignInWays.test.tsx, and the API's in apps/api/test/google.test.ts.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmailSection } from "./AccountEmail";
import { ApiError } from "./api";
import { googleReturn } from "./google";
import { ASK_FOR_INVITATION, SignIn } from "./Home";
import { Register } from "./Register";
import { PRIVACY, TERMS } from "./Terms";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const AT_GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=s";
const offered = (over: object = {}) => ({
  ...emptyApi(),
  signInOffer: vi.fn(async () => ({ google: true, password: false, signUp: false })),
  googleStart: vi.fn(async () => AT_GOOGLE),
  ...over,
});
/** Presses a button once it can be: one that keeps its room for an answer is there before it. */
const press = async (name: string) => {
  const button = () => screen.getByRole<HTMLButtonElement>("button", { name });
  await waitFor(() => expect(button().disabled).toBe(false));
  await act(async () => {
    fireEvent.click(button());
  });
};

describe("what a round trip left in the address", () => {
  it("is read as one of the app's own words, with a day only when it is one", () => {
    expect(googleReturn("")).toBeNull();
    expect(googleReturn("?google=unknown")).toEqual({ outcome: "unknown", until: null });
    expect(googleReturn("?google=closed&until=2027-01-18")?.until).toMatch(/2027/);
    expect(googleReturn("?google=deleted&until=soon")).toEqual({ outcome: "deleted", until: null });
    expect(googleReturn("?google=deleted&until=2027-13-45")?.until).toBeNull();
    // Nothing else is a word of the app's, whatever it says.
    expect(googleReturn("?google=signed-in")).toBeNull();
    expect(googleReturn("?google=%3Cscript%3E")).toBeNull();
    expect(googleReturn("?google=")).toBeNull();
  });
});

describe("the sign-in card", () => {
  it("offers the passkey alone until the API says Google is on", async () => {
    const api = {
      ...emptyApi(),
      signInOffer: vi.fn(async () => ({ google: false, password: false, signUp: false })),
    };
    render(<SignIn api={api} next={null} />);
    await waitFor(() => expect(api.signInOffer).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Sign in with a passkey" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    cleanup();
    // And when the offer could not be read.
    const failing = {
      ...emptyApi(),
      signInOffer: vi.fn(async () => {
        throw new ApiError(500, "no answer");
      }),
    };
    render(<SignIn api={failing} next={null} />);
    await waitFor(() => expect(failing.signInOffer).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps its first line and the room of its buttons while the offer is on its way (#948)", async () => {
    let answer: (offer: { google: boolean; password: boolean; signUp: boolean }) => void = () => {};
    const signInOffer = () =>
      new Promise<{ google: boolean; password: boolean; signUp: boolean }>((resolve) => {
        answer = resolve;
      });
    const { container } = render(<SignIn api={{ ...emptyApi(), signInOffer }} next={null} />);
    const first = () => container.querySelector(".welcome-line")?.textContent;
    const before = first();
    const room = container.querySelector<HTMLButtonElement>(".with-google.not-yet");
    expect(room?.disabled).toBe(true);
    await act(async () => answer({ google: true, password: false, signUp: true }));
    expect(first()).toBe(before);
    expect(container.querySelector(".not-yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBe(room);
  });

  it("tells a newcomer how to get in, one way at a time (#941)", async () => {
    const card = async (signUp: boolean) => {
      const api = {
        ...emptyApi(),
        signInOffer: vi.fn(async () => ({ google: false, password: false, signUp })),
      };
      render(<SignIn api={api} next={null} />);
      // The terms and the policy are there either way.
      expect(screen.getByRole("link", { name: "Terms of use" }).getAttribute("href")).toBe(TERMS);
      expect(screen.getByRole("link", { name: "Privacy policy" }).getAttribute("href")).toBe(
        PRIVACY,
      );
    };
    await card(false);
    const ask = await screen.findByRole("link", { name: /^ask for one at/ });
    expect(ask.getAttribute("href")).toBe(ASK_FOR_INVITATION);
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
    cleanup();
    await card(true);
    expect(await screen.findByRole("link", { name: "Create an account" })).toBeTruthy();
    expect(screen.queryByText(/by invitation/)).toBeNull();
  });

  it("has the reviewer's password form only while it is offered (decision 1252)", async () => {
    render(<SignIn api={offered()} next={null} />);
    await screen.findByRole("button", { name: "Continue with Google" });
    expect(screen.queryByText("Sign in with a password")).toBeNull();
    cleanup();
    const reviewSignIn = vi
      .fn()
      .mockRejectedValueOnce(new Error("That user name and password do not open an account."))
      .mockResolvedValueOnce({ id: "1", name: "App Review" });
    const onSignedIn = vi.fn();
    const api = offered({
      signInOffer: vi.fn(async () => ({ google: false, password: true, signUp: false })),
      reviewSignIn,
    });
    render(<SignIn api={api} next={null} onSignedIn={onSignedIn} />);
    fireEvent.click(await screen.findByText("Sign in with a password"));
    fireEvent.change(screen.getByLabelText("User name"), { target: { value: "app-review" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
    await press("Sign in");
    expect(screen.getByRole("alert").textContent).toContain("do not open an account");
    expect(onSignedIn).not.toHaveBeenCalled();
    await press("Sign in");
    expect(reviewSignIn).toHaveBeenLastCalledWith("app-review", "secret");
    expect(onSignedIn).toHaveBeenCalledWith({ id: "1", name: "App Review" });
  });

  it("leaves for Google, with the hand-off the card was asked for", async () => {
    const api = offered();
    const navigate = vi.fn();
    const next = "https://api.test/assistant-sign-in?request=abc";
    render(<SignIn api={api} next={next} navigate={navigate} />);
    await screen.findByRole("button", { name: "Continue with Google" });
    await press("Continue with Google");
    expect(api.googleStart).toHaveBeenCalledWith({ purpose: "sign-in", continue: next });
    expect(navigate).toHaveBeenCalledWith(AT_GOOGLE);
    // The passkey was not asked for.
    expect(api.signIn).not.toHaveBeenCalled();
  });

  it("says why when the round trip could not begin, and stays", async () => {
    const api = offered({
      googleStart: vi.fn(async () => {
        throw new ApiError(502, "Google could not be reached. Try again in a moment.");
      }),
    });
    const navigate = vi.fn();
    render(<SignIn api={api} next={null} navigate={navigate} />);
    await screen.findByRole("button", { name: "Continue with Google" });
    await press("Continue with Google");
    expect((await screen.findByRole("alert")).textContent).toContain("could not be reached");
    expect(navigate).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue with Google" }).disabled,
    ).toBe(false);
  });

  it("says in its own words what a round trip came to, and takes it out of the address", async () => {
    for (const [query, words] of [
      ["google=unknown", "No account opens with that Google account."],
      ["google=paused", "This account is paused. Get help at http://localhost:5175/support."],
      [
        "google=closed&until=2027-01-18",
        "This account was closed and will be deleted on 18 January 2027. If that is a mistake, get help at http://localhost:5175/support.",
      ],
      ["google=invite", "That invitation no longer works"],
      ["google=off", "Signing in with Google is not available."],
      ["google=failed", "did not finish"],
    ] as const) {
      window.history.replaceState(null, "", `/?${query}&shelf=all`);
      const view = render(<SignIn api={offered()} next={null} />);
      expect((await screen.findByRole("alert")).textContent, query).toContain(words);
      expect(window.location.search).toBe("?shelf=all");
      view.unmount();
    }
  });

  it("lets a member who deleted their account keep it with Google", async () => {
    window.history.replaceState(null, "", "/?google=deleted&until=2027-01-18");
    const api = offered();
    const navigate = vi.fn();
    render(<SignIn api={api} next={null} navigate={navigate} />);
    expect((await screen.findByRole("status")).textContent).toMatch(
      /^You deleted this account\. It will be gone for good on .*2027.*Until then you can keep it\.$/,
    );
    expect(screen.queryByRole("button", { name: "Sign in with a passkey" })).toBeNull();
    await press("Keep my account");
    expect(api.googleStart).toHaveBeenCalledWith({ purpose: "sign-in", keepAccount: true });
    expect(navigate).toHaveBeenCalledWith(AT_GOOGLE);
    expect(api.signIn).not.toHaveBeenCalled();
  });
});

describe("the invite page", () => {
  const invited = (over: object = {}) =>
    offered({ inviteLink: vi.fn(async () => ({ account: null })), ...over });

  it("makes the account with Google once a name is typed", async () => {
    const api = invited();
    const navigate = vi.fn();
    render(<Register api={api} hash="#invite=abc" onDone={() => {}} navigate={navigate} />);
    await screen.findByRole("button", { name: "Continue with Google" });
    // Without a name the browser says so, and nothing is asked.
    await press("Continue with Google");
    expect(api.googleStart).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Your name"), { target: { value: " David " } });
    await press("Continue with Google");
    expect(api.googleStart).toHaveBeenCalledWith({
      purpose: "register",
      token: "abc",
      name: "David",
    });
    expect(navigate).toHaveBeenCalledWith(AT_GOOGLE);
    expect(api.register).not.toHaveBeenCalled();
  });

  it("offers a passkey alone where Google is off, and for a link back into an account", async () => {
    const off = {
      ...emptyApi(),
      inviteLink: vi.fn(async () => ({ account: null })),
      signInOffer: vi.fn(async () => ({ google: false, password: false, signUp: false })),
    };
    const first = render(<Register api={off} hash="#invite=abc" onDone={() => {}} />);
    await screen.findByLabelText("Your name");
    await waitFor(() => expect(off.signInOffer).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    first.unmount();
    // A link that names an account adds a passkey to it, whatever is on.
    const back = invited({ inviteLink: vi.fn(async () => ({ account: "Ada" })) });
    render(<Register api={back} hash="#invite=back" onDone={() => {}} />);
    await screen.findByText("Ada");
    await waitFor(() => expect(back.signInOffer).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
  });
});

describe("the e-mail address of an account that signs in with Google alone", () => {
  it("asks to continue with Google first, and asks for no passkey", async () => {
    const me = { id: "u2", name: "Ada", admin: false };
    const changeEmail = vi.fn(async () => {
      throw new ApiError(403, "Continue with Google again to change your e-mail address.");
    });
    const api = offered({
      me: vi.fn(async () => me),
      changeEmail,
      signIn: vi.fn(async () => me),
      signInWays: vi.fn(async () => ({
        passkeys: [],
        google: { label: "ada@gmail.test", createdAt: 1, lastUsedAt: null },
        googleOffered: true,
        check: "google" as const,
      })),
    });
    const navigate = vi.fn();
    render(<EmailSection api={api} navigate={navigate} />);
    await screen.findByText("Your account has no e-mail address yet.");
    fireEvent.change(screen.getByLabelText("Your e-mail address"), {
      target: { value: "ada@example.test" },
    });
    await press("Send confirmation link");
    expect(await screen.findByText(/^Continue with Google first/)).toBeTruthy();
    expect(api.signIn).not.toHaveBeenCalled();
    expect(changeEmail).toHaveBeenCalledTimes(1);
    await press("Continue with Google");
    expect(api.googleStart).toHaveBeenCalledWith({ purpose: "check" });
    expect(navigate).toHaveBeenCalledWith(AT_GOOGLE);
  });
});
