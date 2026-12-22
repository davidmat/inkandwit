/**
 * The passkey check on the way to the admin portal (decision 762): the web app's part of the
 * portal's sign-in. The API's side is tested in apps/api/test/admin-service.test.ts.
 */

import type { Me } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Account } from "./account";
import { Confirm } from "./Confirm";
import { continueTo, Home } from "./Home";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const API = "http://localhost:8787";
const HAND_OFF = `${API}/admin-sign-in?state=abcdefghijklmnop0123`;
const at = (path: string, next: string) =>
  window.history.replaceState(null, "", `${path}?continue=${encodeURIComponent(next)}`);

describe("the way to the admin portal", () => {
  it("is one of the hand-offs a sign-in may continue to", () => {
    expect(continueTo(`?continue=${encodeURIComponent(HAND_OFF)}`, API)).toBe(HAND_OFF);
    expect(
      continueTo(
        `?continue=${encodeURIComponent(HAND_OFF.replace(API, "https://evil.example"))}`,
        API,
      ),
    ).toBeNull();
    // A name every object has is not a hand-off.
    expect(continueTo(`?continue=${encodeURIComponent(`${API}/constructor`)}`, API)).toBeNull();
    expect(continueTo(`?continue=${encodeURIComponent(`${API}/toString`)}`, API)).toBeNull();
  });

  it("signs a signed-out admin in and goes on to the hand-off", async () => {
    at("/", HAND_OFF);
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => null),
      signIn: vi.fn(async () => ({ id: "u", name: "David", admin: true })),
    };
    render(<Home api={api} navigate={navigate} />);
    expect(await screen.findByText("Sign in to open the admin portal.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(HAND_OFF));
    expect(screen.getByText("Signed in. Taking you to the admin portal…")).toBeTruthy();
  });

  it("asks for the passkey again, then goes back to the hand-off", async () => {
    at("/confirm", HAND_OFF);
    const navigate = vi.fn();
    const signedIn = vi.fn();
    window.addEventListener("library:signed-in", signedIn);
    const api = {
      ...emptyApi(),
      signIn: vi.fn(async () => ({ id: "u", name: "David", admin: true })),
    };
    render(<Confirm api={api} navigate={navigate} />);
    expect(screen.getByText(/asks for your passkey each time you open it/)).toBeTruthy();
    // Nothing happens until the admin asks: a passkey needs a press.
    expect(api.signIn).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm with your passkey" }));
    });
    // The passkey is asked to check who is using it, not only that someone is there.
    expect(api.signIn).toHaveBeenCalledTimes(1);
    expect(api.signIn).toHaveBeenCalledWith({ verifyUser: true });
    expect(navigate).toHaveBeenCalledWith(HAND_OFF);
    expect(signedIn).toHaveBeenCalledTimes(1);
    window.removeEventListener("library:signed-in", signedIn);
  });

  it("has its name at the top inside the shell, and none on the signed-out card", () => {
    at("/confirm", HAND_OFF);
    const api = { ...emptyApi(), signIn: vi.fn() };
    // Signed out the card's lockup is the page's heading, so the page adds none.
    const alone = render(
      <Account.Provider value={null}>
        <Confirm api={api} />
      </Account.Provider>,
    );
    expect(screen.queryByRole("heading")).toBeNull();
    alone.unmount();
    render(
      <Account.Provider value={{ id: "u", name: "David", admin: true } as Me}>
        <Confirm api={api} />
      </Account.Provider>,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Confirm it is you");
  });

  it("stays on the page and says why when the passkey is not accepted", async () => {
    at("/confirm", HAND_OFF);
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      signIn: vi.fn(async () => {
        throw new Error("The passkey prompt was dismissed.");
      }),
    };
    render(<Confirm api={api} navigate={navigate} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm with your passkey" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The passkey prompt was dismissed.",
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Confirm with your passkey" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("leads nowhere but the portal's hand-off", () => {
    const navigate = vi.fn();
    const api = { ...emptyApi(), signIn: vi.fn() };
    for (const next of [
      `${API}/bench-sign-in?state=abcdefghijklmnop0123`,
      `${API}/assistant-sign-in?continue=x`,
      "https://evil.example/admin-sign-in?state=abcdefghijklmnop0123",
      `${API}/items`,
    ]) {
      at("/confirm", next);
      render(<Confirm api={api} navigate={navigate} />);
      expect(screen.getByText("There is nothing to confirm here.")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      cleanup();
    }
    window.history.replaceState(null, "", "/confirm");
    render(<Confirm api={api} navigate={navigate} />);
    expect(screen.getByText("There is nothing to confirm here.")).toBeTruthy();
    expect(api.signIn).not.toHaveBeenCalled();
  });
});
