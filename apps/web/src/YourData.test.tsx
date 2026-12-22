/** Your data in Membership: the library's archives as links the browser downloads (decision 965). */
import type { ExportPart } from "@library/schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyApi } from "./testing";
import { DownloadSection } from "./YourData";

afterEach(cleanup);

const parts: ExportPart[] = [
  { id: "d", kind: "data", count: 0, bytes: null },
  { id: "i1", kind: "items", count: 500, bytes: null },
  { id: "i2", kind: "items", count: 1, bytes: null },
  { id: "f", kind: "files", count: 2, bytes: 3 * 1024 * 1024 },
];

describe("Download everything", () => {
  it("lists the archives when asked, each a link to its download", async () => {
    const api = { ...emptyApi(), exportPlan: vi.fn(async () => ({ parts })) };
    render(<DownloadSection api={api} />);
    expect(api.exportPlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show my archives" }));
    const list = await screen.findByRole("list", { name: "Your archives" });
    const links = within(list).getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Download Data", api.exportUrl("d")],
      ["Download Items 1 of 2", api.exportUrl("i1")],
      ["Download Items 2 of 2", api.exportUrl("i2")],
      ["Download Files", api.exportUrl("f")],
    ]);
    expect(list.textContent).toContain("500 items with their text");
    expect(list.textContent).toContain("1 item with");
    expect(list.textContent).toContain("2 files, 3.0 MB");
  });

  it("says why a download did not start, once", () => {
    for (const [word, says] of [
      ["busy", /Wait a minute/],
      ["gone", /Show your archives again/],
    ] as const) {
      window.history.replaceState(null, "", `/membership?section=data&download=${word}`);
      render(<DownloadSection api={emptyApi()} />);
      expect(screen.getByRole("alert").textContent).toMatch(says);
      expect(window.location.search).toBe("?section=data");
      cleanup();
    }
    window.history.replaceState(null, "", "/membership?section=data&download=<b>else</b>");
    render(<DownloadSection api={emptyApi()} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why when the archives cannot be listed, and can be asked again", async () => {
    const exportPlan = vi.fn(async () => {
      throw new Error("Not just now.");
    });
    render(<DownloadSection api={{ ...emptyApi(), exportPlan }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show my archives" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not just now.");
    fireEvent.click(screen.getByRole("button", { name: "Show my archives" }));
    expect(exportPlan).toHaveBeenCalledTimes(2);
  });
});
