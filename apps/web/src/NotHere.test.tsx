import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WHEN_NOT_HERE } from "./NotHere";

/** A small app: a shell, one page that is there and one that breaks while it is drawn. */
function app(path: string) {
  const root = createRootRoute({
    component: () => (
      <div data-testid="shell">
        <Outlet />
      </div>
    ),
  });
  const routeTree = root.addChildren([
    createRoute({ getParentRoute: () => root, path: "/", component: () => <p>Reading</p> }),
    createRoute({
      getParentRoute: () => root,
      path: "/broken",
      component: () => {
        throw new Error("Cannot read properties of undefined (reading 'map')");
      },
    }),
  ]);
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    ...WHEN_NOT_HERE,
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("what the router shows when it has no page (decision 906)", () => {
  it("says that nothing is at an address, inside the shell, with a way to the Library", async () => {
    render(<RouterProvider router={app("/nowhere")} />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Nothing here");
    const shell = screen.getByTestId("shell");
    expect(shell.textContent).toContain("Nothing is at this address.");
    // Never the router's own two words.
    expect(shell.textContent).not.toContain("Not Found");
    expect(screen.getByRole("link", { name: "Go to your Library" }).getAttribute("href")).toBe("/");
    expect(document.title).toContain("Nothing here");
  });

  it("says that a page broke, without what broke, and offers to load it again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    try {
      render(<RouterProvider router={app("/broken")} />);
      const said = await screen.findByRole("alert");
      expect(said.textContent).toBe("It ran into a problem while it was being drawn.");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
        "This page could not be shown",
      );
      // Still inside the shell, so the sidebar and the tab bar lead away from it.
      expect(screen.getByTestId("shell").contains(said)).toBe(true);
      // What broke is for the console.
      expect(document.body.textContent).not.toContain("Cannot read properties");
      expect(document.body.textContent).not.toContain("Something went wrong!");
      expect(logged.mock.calls.flat().some((value) => value instanceof Error)).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Reload the page" }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
