// @vitest-environment jsdom
/**
 * An account without an invitation (decision 1254): the page that asks for the link, and the way
 * to it. The API's side is tested in apps/api/test/sign-up.test.ts.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { config } from "./config";
import { SignIn } from "./Home";
import { SignUp } from "./SignUp";
import { emptyApi } from "./testing";

afterEach(cleanup);

const offering = (signUp: boolean) => ({
  ...emptyApi(),
  signInOffer: async () => ({ google: false, password: false, signUp }),
});

const send = (email: string) =>
  act(async () => {
    fireEvent.change(screen.getByLabelText("Your e-mail address"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
  });

describe("creating an account without an invitation", () => {
  it("sends a link to the address typed, and names the terms before", async () => {
    const signUp = vi.fn(async () => undefined);
    render(<SignUp api={{ ...offering(true), signUp }} />);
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
    render(<SignUp api={{ ...offering(true), signUp }} />);
    await send("ada@example.test");
    expect((await screen.findByRole("alert")).textContent).toContain("closed at the moment");
    expect(screen.getByRole("button", { name: "Send me a link" })).toBeTruthy();
  });

  it("says that new accounts are closed before anything is typed, with the other way in", async () => {
    const { unmount } = render(<SignUp api={offering(false)} />);
    const ask = await screen.findByRole("link", { name: "Ask for an invitation" });
    expect(ask.getAttribute("href")).toBe("https://inkandwit.app/#invitation");
    expect(screen.queryByLabelText("Your e-mail address")).toBeNull();
    unmount();
    // An offer that cannot be read closes nothing.
    const failing = {
      ...emptyApi(),
      signInOffer: async () => {
        throw new ApiError(503, "Away.");
      },
    };
    await act(async () => {
      render(<SignUp api={failing} />);
    });
    expect(screen.getByLabelText("Your e-mail address")).toBeTruthy();
  });

  it("keeps the way back to the app that asked, and goes on from there", async () => {
    const next = `${config.apiUrl}/app-sign-in?challenge=c&state=s`;
    const kept = encodeURIComponent(next);
    const { unmount } = render(<SignIn api={offering(true)} next={next} />);
    const link = await screen.findByRole("link", { name: "Create an account" });
    expect(link.getAttribute("href")).toBe(`/sign-up?continue=${kept}`);
    unmount();
    render(<SignUp api={{ ...offering(true), signUp: async () => undefined }} next={next} />);
    expect(screen.getByRole("link", { name: "I have an account" }).getAttribute("href")).toBe(
      `/?continue=${kept}`,
    );
    await send("ada@example.test");
    expect(
      (await screen.findByRole("link", { name: "I have made my account" })).getAttribute("href"),
    ).toBe(next);
  });

  it("offers no way on to somebody who came from nowhere", async () => {
    render(<SignUp api={{ ...offering(true), signUp: async () => undefined }} />);
    await send("ada@example.test");
    await screen.findByRole("status");
    expect(screen.queryByRole("link", { name: "I have made my account" })).toBeNull();
  });

  it("is offered on the sign-in card only while sign-up is open", async () => {
    const { unmount } = render(<SignIn api={offering(true)} />);
    expect(await screen.findByRole("link", { name: "Create an account" })).toHaveProperty(
      "pathname",
      "/sign-up",
    );
    unmount();
    await act(async () => {
      render(<SignIn api={offering(false)} />);
    });
    expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
  });
});
