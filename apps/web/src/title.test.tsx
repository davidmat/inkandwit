// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shell } from "./Shell";
import { emptyApi } from "./testing";
import { nameApp, placeFor, titleFor, usePageTitle } from "./title";

afterEach(cleanup);

function Thing({ name }: { name: string | null }) {
  usePageTitle(name);
  return <p>Page</p>;
}

/** The shell at an address, signed in or out, around a page that may name what it shows. */
function shell(path: string, name: string | null = null, signedIn = true) {
  const api = {
    ...emptyApi(),
    me: vi.fn(async () => (signedIn ? { id: "u1", name: "David", admin: false } : null)),
  };
  return (
    <Shell api={api} path={path}>
      <Thing name={name} />
    </Shell>
  );
}

describe("the tab's title (#361)", () => {
  it("names the place an address is in", () => {
    expect(placeFor("/")).toBe("Reading");
    expect(placeFor("/reference")).toBe("Reference");
    expect(placeFor("/items/a1")).toBe("Library");
    expect(placeFor("/periodicals/entries/en1")).toBe("Periodicals");
    expect(placeFor("/encyclopedia/pg1")).toBe("Encyclopedia");
    expect(placeFor("/desk/drafts/dr1")).toBe("Writing desk");
    expect(placeFor("/confirm")).toBe("Confirm it is you");
    // Not a place of its own: only the start of a name is shared.
    expect(placeFor("/chatter")).toBeNull();
  });

  it("puts what is open first, then the place, then the app", () => {
    expect(titleFor("Agent scaffolding", "Encyclopedia")).toBe(
      "Agent scaffolding · Encyclopedia · Ink & Wit",
    );
    expect(titleFor(null, "Encyclopedia")).toBe("Encyclopedia · Ink & Wit");
    expect(titleFor(null, null)).toBe("Ink & Wit");
  });

  it("ends in the environment's name, as its manifest has it", () => {
    nameApp("Ink & Wit staging");
    try {
      expect(titleFor("Agent scaffolding", "Encyclopedia")).toBe(
        "Agent scaffolding · Encyclopedia · Ink & Wit staging",
      );
      expect(document.title).toMatch(/Ink & Wit staging$/);
    } finally {
      nameApp("Ink & Wit");
    }
  });

  it("is the place while the page loads, gains the thing's name, and follows it", async () => {
    const view = render(shell("/encyclopedia/pg1"));
    await vi.waitFor(() => expect(document.title).toBe("Encyclopedia · Ink & Wit"));
    view.rerender(shell("/encyclopedia/pg1", "  Agent\n scaffolding "));
    expect(document.title).toBe("Agent scaffolding · Encyclopedia · Ink & Wit");
    view.rerender(shell("/encyclopedia/pg1", "Agent harnesses"));
    expect(document.title).toBe("Agent harnesses · Encyclopedia · Ink & Wit");
  });

  it("drops the last page's name when the page goes", async () => {
    const view = render(shell("/items/a1", "The bitter lesson, revisited"));
    await vi.waitFor(() =>
      expect(document.title).toBe("The bitter lesson, revisited · Library · Ink & Wit"),
    );
    // The next address, and its page does not know its thing yet.
    view.rerender(shell("/periodicals/entries/en1"));
    expect(document.title).toBe("Periodicals · Ink & Wit");
    view.unmount();
    expect(document.title).toBe("Periodicals · Ink & Wit");
  });

  it("names the form when signed out", async () => {
    const view = render(shell("/", null, false));
    await vi.waitFor(() => expect(document.title).toBe("Sign in · Ink & Wit"));
    view.rerender(shell("/register", null, false));
    await vi.waitFor(() => expect(document.title).toBe("Join · Ink & Wit"));
    // The step before the admin portal has its own form on the card (decision 776).
    view.rerender(shell("/confirm", null, false));
    await vi.waitFor(() => expect(document.title).toBe("Confirm it is you · Ink & Wit"));
  });
});
