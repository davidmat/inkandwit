import { expect, it, vi } from "vitest";
import { PdfView } from "../src/index";

it("lets go of a page's picture once it is far away, and draws it again", async () => {
  let tell: (entries: Partial<IntersectionObserverEntry>[]) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(seen: typeof tell) {
        tell = seen;
      }
      observe() {}
      disconnect() {}
    },
  );
  const drawn: number[] = [];
  const root = document.createElement("div");
  const page = { width: 600, height: 800, spans: [] };
  const view = new PdfView(
    root,
    { pages: [page, page] },
    "",
    async (index, canvas) => {
      drawn.push(index);
      canvas.width = 100;
    },
    { letsGo: true },
  );
  const first = root.querySelector(".pdf-page") as HTMLElement;
  const canvas = first.querySelector("canvas");
  const near = (isIntersecting: boolean) => tell([{ target: first, isIntersecting }]);
  near(true);
  await Promise.resolve();
  expect(canvas?.width).toBe(100);
  near(false);
  expect(canvas?.width).toBe(0);
  // Left before it was drawn, it holds no picture either.
  near(true);
  near(false);
  await new Promise((resolve) => setTimeout(resolve));
  expect(canvas?.width).toBe(0);
  near(true);
  await new Promise((resolve) => setTimeout(resolve));
  expect(canvas?.width).toBe(100);
  expect(drawn).toEqual([0, 0, 0]);
  view.destroy();
  vi.unstubAllGlobals();
});
