import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appHref, handleAppLinks, REST_MS } from "./links";
import * as serviceWorker from "./service-worker";

function anchor(html: string) {
  document.body.innerHTML = html;
  return document.body.querySelector("a") as HTMLAnchorElement;
}

describe("appHref", () => {
  it("keeps links to the app's screens and leaves the rest to the browser", () => {
    expect(appHref(anchor('<a href="/items/i1"><b>Title</b></a>').firstChild, location)).toBe(
      "/items/i1",
    );
    expect(appHref(anchor('<a href="/search?q=x">s</a>'), location)).toBe("/search?q=x");
    expect(appHref(anchor('<a href="https://example.com/a">x</a>'), location)).toBeNull();
    expect(appHref(anchor('<a href="/items/i1" target="_blank">x</a>'), location)).toBeNull();
    expect(appHref(anchor('<a href="/items/i1" download>x</a>'), location)).toBeNull();
    expect(appHref(anchor('<a href="/manifest.webmanifest">x</a>'), location)).toBeNull();
    expect(appHref(anchor('<a href="/screenshots/wide.png">x</a>'), location)).toBeNull();
    expect(appHref(anchor('<a href="/periodicals/folders/Node.js">x</a>'), location)).toBe(
      "/periodicals/folders/Node.js",
    );
    expect(appHref(anchor('<a href="http://[bad">x</a>'), location)).toBeNull();
    expect(appHref(anchor(`<a href="${location.pathname}#notes">x</a>`), location)).toBeNull();
    expect(appHref(document.body, location)).toBeNull();
  });
});

describe("handleAppLinks", () => {
  let stop = () => {};
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });
  const routers = () => ({
    navigate: vi.fn(async () => {}),
    preloadRoute: vi.fn(async () => {}),
  });
  const point = (on: Element, type: string) =>
    on.dispatchEvent(
      type.startsWith("touch")
        ? Object.assign(new Event(type, { bubbles: true }), { touches: [{}] })
        : new MouseEvent(type, { bubbles: true }),
    );

  it("navigates in the app on a plain click and loads ahead on hover", () => {
    const router = {
      navigate: vi.fn(async () => {}),
      preloadRoute: vi.fn(async () => {}),
    };
    stop = handleAppLinks(router);
    const link = anchor('<a href="/items/i1">Title</a>');
    link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    vi.advanceTimersByTime(REST_MS);
    expect(router.preloadRoute).toHaveBeenCalledTimes(1);
    expect(router.preloadRoute).toHaveBeenCalledWith({ href: "/items/i1" });

    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(router.navigate).toHaveBeenCalledWith({ href: "/items/i1" });

    const newTab = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    link.dispatchEvent(newTab);
    expect(newTab.defaultPrevented).toBe(false);
    expect(router.navigate).toHaveBeenCalledTimes(1);
  });

  it("loads nothing for rows the pointer or the keyboard only passes (#866)", () => {
    const router = routers();
    stop = handleAppLinks(router);
    document.body.innerHTML = Array.from(
      { length: 10 },
      (_, i) => `<a href="/items/i${i}">Row ${i}</a>`,
    ).join("");
    const rows = [...document.body.querySelectorAll("a")];
    for (const [on, off] of [
      ["mouseover", "mouseout"],
      ["focusin", "focusout"],
    ] as const)
      for (const row of rows) {
        point(row, on);
        vi.advanceTimersByTime(40);
        point(row, off);
      }
    vi.advanceTimersByTime(1000);
    expect(router.preloadRoute).not.toHaveBeenCalled();
    // Rested on, its screen is loaded once; the click that follows loads nothing more.
    point(rows[3] as Element, "mouseover");
    vi.advanceTimersByTime(REST_MS);
    point(rows[3] as Element, "mouseover");
    vi.advanceTimersByTime(REST_MS);
    expect(router.preloadRoute.mock.calls).toEqual([[{ href: "/items/i3" }]]);
  });

  it("loads for a tap, and not for a touch that scrolls or a member who saves data (#866)", () => {
    const router = routers();
    stop = handleAppLinks(router);
    const row = anchor('<a href="/items/i1">Title</a>');
    for (const type of ["touchstart", "touchmove", "touchend"]) point(row, type);
    for (const type of ["touchstart", "touchcancel"]) point(row, type);
    vi.advanceTimersByTime(1000);
    expect(router.preloadRoute).not.toHaveBeenCalled();
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: { saveData: true },
    });
    try {
      for (const type of ["touchstart", "touchend", "mouseover"]) point(row, type);
      vi.advanceTimersByTime(1000);
      expect(router.preloadRoute).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, "connection");
    }
    for (const type of ["touchstart", "touchend"]) point(row, type);
    expect(router.preloadRoute).toHaveBeenCalledTimes(1);
  });

  it("leaves a click that a screen already handled", () => {
    const router = { navigate: vi.fn(async () => {}), preloadRoute: vi.fn(async () => {}) };
    stop = handleAppLinks(router);
    const link = anchor('<a href="/items/i1">Title</a>');
    link.addEventListener("click", (event) => event.preventDefault());
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("lets a waiting version take over only on a move to another screen (decision 602)", () => {
    const router = { navigate: vi.fn(async () => {}), preloadRoute: vi.fn(async () => {}) };
    stop = handleAppLinks(router);
    const take = vi.spyOn(serviceWorker, "takeUpdate").mockReturnValue(true);
    const click = (href: string) =>
      anchor(`<a href="${href}">x</a>`).dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
    // The same screen with another query (a tab, a filter): the app routes it, nothing is lost.
    click(`${location.pathname}?history=true`);
    expect(take).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith({ href: `${location.pathname}?history=true` });
    // Another screen, with a version waiting: it takes over and loads that screen.
    click("/encyclopedia");
    expect(take).toHaveBeenCalledWith("/encyclopedia");
    expect(router.navigate).toHaveBeenCalledTimes(1);
    // Nothing waits: the router moves as always.
    take.mockReturnValue(false);
    click("/collections");
    expect(router.navigate).toHaveBeenLastCalledWith({ href: "/collections" });
    take.mockRestore();
  });
});
