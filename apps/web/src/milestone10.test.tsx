/**
 * Milestone 10 in the web app: signing in to connect an MCP client, and actions of connected
 * assistants in the activity log.
 */
import type { Activity } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { continueTo, Home } from "./Home";
import { ActivityPage } from "./Librarian";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

const API = "http://localhost:8787";
const AUTHORIZE = `${API}/assistant-sign-in?continue=${encodeURIComponent(
  "http://localhost:8788/authorize?response_type=code&client_id=abc&state=s1",
)}`;

describe("signing in to connect an assistant", () => {
  it("continues only to the API's sign-in hand-off", () => {
    expect(continueTo(`?continue=${encodeURIComponent(AUTHORIZE)}`, API)).toBe(AUTHORIZE);
    const bench = `${API}/bench-sign-in?state=abcdefghijklmnop0123`;
    expect(continueTo(`?continue=${encodeURIComponent(bench)}`, API)).toBe(bench);
    expect(continueTo("", API)).toBeNull();
    expect(
      continueTo(`?continue=${encodeURIComponent("https://evil.example/authorize")}`, API),
    ).toBeNull();
    expect(continueTo(`?continue=${encodeURIComponent(`${API}/items`)}`, API)).toBeNull();
    expect(continueTo(`?continue=${encodeURIComponent(`${API}/authorize`)}`, API)).toBeNull();
    expect(continueTo("?continue=javascript:alert(1)", API)).toBeNull();
  });

  it("goes back to the consent page after a passkey sign-in", async () => {
    window.history.replaceState(null, "", `/?continue=${encodeURIComponent(AUTHORIZE)}`);
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => null),
      signIn: vi.fn(async () => ({ id: "u", name: "David", admin: false })),
    };
    render(<Home api={api} navigate={navigate} />);
    expect(
      await screen.findByText("Sign in to connect an assistant to your library."),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(AUTHORIZE));
  });

  it("signs in on the way to connecting the Chrome extension (decision 507)", async () => {
    const handOff = `${API}/extension-sign-in?extension=oggkbdkhnammeockkocgfbfnegonbold`;
    expect(continueTo(`?continue=${encodeURIComponent(handOff)}`, API)).toBe(handOff);
    window.history.replaceState(null, "", `/?continue=${encodeURIComponent(handOff)}`);
    const navigate = vi.fn();
    const api = {
      ...emptyApi(),
      me: vi.fn(async () => null),
      signIn: vi.fn(async () => ({ id: "u", name: "David", admin: false })),
    };
    render(<Home api={api} navigate={navigate} />);
    expect(
      await screen.findByText("Sign in to connect the extension to your library."),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with a passkey" }));
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(handOff));
    expect(screen.getByText("Signed in. Taking you back to connect the extension…")).toBeTruthy();
  });

  it("goes straight back when already signed in", async () => {
    window.history.replaceState(null, "", `/?continue=${encodeURIComponent(AUTHORIZE)}`);
    const navigate = vi.fn();
    render(
      <Home
        api={{ ...emptyApi(), me: vi.fn(async () => ({ id: "u", name: "David", admin: false })) }}
        navigate={navigate}
      />,
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(AUTHORIZE));
  });
});

describe("the activity log", () => {
  it("names the connected assistant that made a change", async () => {
    const activity: Activity = {
      id: "a1",
      role: "assistant",
      origin: { via: "mcp", clientId: "https://claude.ai/oauth/client", clientName: "Claude" },
      action: "save",
      targetType: "item",
      targetId: "i1",
      summary: "Saved “https://example.com/essay”",
      reason: "Asked in Claude",
      undoneAt: null,
      createdAt: Date.UTC(2026, 11, 8, 9),
    };
    render(
      <ActivityPage
        api={{
          ...emptyApi(),
          activity: vi.fn(async () => ({ activities: [activity], next: null })),
        }}
      />,
    );
    expect(await screen.findByText(/Claude \(connected assistant\)/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Undo: Saved “https://example.com/essay”" }),
    ).toBeTruthy();
  });
});
