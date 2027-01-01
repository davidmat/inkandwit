// @vitest-environment jsdom
/**
 * An account without an invitation (decision 1254): the page that asks for the link, and the way
 * to it. The API's side is tested in apps/api/test/sign-up.test.ts.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { SignIn } from "./Home";
import { SignUp } from "./SignUp";
import { emptyApi } from "./testing";

afterEach(cleanup);

const send = (email: string) =>
  act(async () => {
    fireEvent.change(screen.getByLabelText("Your e-mail address"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
  });

describe("creating an account without an invitation", () => {
  it("sends a link to the address typed, and names the terms before", async () => {
    const signUp = vi.fn(async () => undefined);
    render(<SignUp api={{ ...emptyApi(), signUp }} />);
    expect(screen.getByText(/You must be 18 or older/)).toBeTruthy();
    await send(" ada@example.test ");
    expect(signUp).toHaveBeenCalledWith("ada@example.test");
    expect((await screen.findByRole("status")).textContent).toContain("ada@example.test");
    expect(screen.queryByRole("button", { name: "Send me a link" })).toBeNull();
  });

  it("says why there can be no account just now, and keeps the form", async () => {
    const signUp = vi.fn(async () => {
      throw new ApiError(403, "New accounts are closed at the moment.");
    });
    render(<SignUp api={{ ...emptyApi(), signUp }} />);
    await send("ada@example.test");
    expect((await screen.findByRole("alert")).textContent).toContain("closed at the moment");
    expect(screen.getByRole("button", { name: "Send me a link" })).toBeTruthy();
  });

  it("is offered on the sign-in card only while sign-up is open", async () => {
    const offer = (signUp: boolean) => async () => ({ google: false, password: false, signUp });
    const { unmount } = render(<SignIn api={{ ...emptyApi(), signInOffer: offer(true) }} />);
    expect(await screen.findByRole("link", { name: "Create an account" })).toHaveProperty(
      "pathname",
      "/sign-up",
    );
    unmount();
    await act(async () => {
      render(<SignIn api={{ ...emptyApi(), signInOffer: offer(false) }} />);
    });
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
  });
});
