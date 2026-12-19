// @vitest-environment jsdom
/**
 * "Lost your passkey?" (milestone 19, criterion 10): the page that asks for a link back into an
 * account. The API's side is tested in apps/api/test/recovery.test.ts.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { Recover } from "./Recover";
import { emptyApi } from "./testing";

afterEach(cleanup);

const send = (email: string) =>
  act(async () => {
    fireEvent.change(screen.getByLabelText("Your e-mail address"), { target: { value: email } });
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
  });

describe("Lost your passkey?", () => {
  it("asks for a link to the address typed, and never says whether an account has it", async () => {
    const recover = vi.fn(async () => undefined);
    render(<Recover api={{ ...emptyApi(), recover }} />);
    await send(" ada@example.test ");
    expect(recover).toHaveBeenCalledWith("ada@example.test");
    const said = (await screen.findByRole("status")).textContent ?? "";
    expect(said).toContain("If an account has the confirmed address ada@example.test");
    expect(screen.getByText(/works once, for an hour/)).toBeTruthy();
    // The form is gone: one more link is asked for from the sign-in card.
    expect(screen.queryByRole("button", { name: "Send me a link" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toHaveProperty("pathname", "/");
  });

  it("shows why a request was refused, and keeps the form", async () => {
    const recover = vi.fn(async () => {
      throw new ApiError(429, "Too many tries. Wait a minute, then try again.");
    });
    render(<Recover api={{ ...emptyApi(), recover }} />);
    await send("ada@example.test");
    expect((await screen.findByRole("alert")).textContent).toContain("Wait a minute");
    expect(screen.getByRole("button", { name: "Send me a link" })).toBeTruthy();
  });
});
