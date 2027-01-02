/**
 * What each place that asks for a passkey says when the prompt is closed, or when the browser has
 * none (#856). Which fault gets which words is tested in `api/core.test.ts`.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { Confirm } from "./Confirm";
import { config } from "./config";
import { NO_PASSKEYS, PASSKEY_NOT_USED } from "./failures";
import { SignIn } from "./Home";
import { Register } from "./Register";
import { SignInWaysSection } from "./SignInWays";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  window.history.pushState(null, "", "/");
});

const me = { id: "u1", name: "Ada", admin: false };
const closed = () => Promise.reject(new ApiError(400, PASSKEY_NOT_USED));
const api = (over: object = {}) => ({
  ...emptyApi(),
  me: async () => me,
  inviteLink: async () => ({ account: "Ada" }),
  signInWays: async () => ({
    passkeys: [],
    google: null,
    googleOffered: false,
    check: "passkey" as const,
  }),
  signIn: closed,
  register: closed,
  addPasskey: closed,
  ...over,
});
describe("a passkey prompt that was closed", () => {
  it.each<[string, ReactElement, string]>([
    ["the sign-in card", <SignIn key="s" api={api()} />, "Sign in with a passkey"],
    [
      "an invitation",
      <Register key="r" api={api()} hash="#invite=a" onDone={() => {}} />,
      "Create passkey",
    ],
    ["Membership", <SignInWaysSection key="w" api={api()} />, "Add a passkey"],
  ])("is no failure on %s, and can be tried again", async (_, page, button) => {
    render(page);
    const pressed = await screen.findByRole("button", { name: button });
    await act(async () => {
      fireEvent.click(pressed);
    });
    expect((await screen.findByText(PASSKEY_NOT_USED)).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: button }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("is no failure where a passkey is asked once more", async () => {
    window.history.pushState(
      null,
      "",
      `/confirm?continue=${encodeURIComponent(`${config.apiUrl}/admin-sign-in?state=abcdefghijklmnop0123`)}`,
    );
    render(<Confirm api={api()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm with your passkey" }));
    });
    expect((await screen.findByText(PASSKEY_NOT_USED)).getAttribute("role")).toBe("status");
  });
});

describe("a browser without passkeys", () => {
  it("is said on the card and on an invitation, in place of a button that cannot work", async () => {
    const none = api({ passkeysWork: () => false });
    const card = render(<SignIn api={none} />);
    await screen.findByText(NO_PASSKEYS);
    expect(screen.queryByRole("button", { name: "Sign in with a passkey" })).toBeNull();
    card.unmount();
    render(<Register api={none} hash="#invite=a" onDone={() => {}} />);
    await screen.findByText(NO_PASSKEYS);
    expect(screen.queryByRole("button", { name: "Create passkey" })).toBeNull();
  });
});
