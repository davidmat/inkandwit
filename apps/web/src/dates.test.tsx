/** Milestone 17 (decision 327): the Sources list says when what each source says was true. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { asOfText, pageParts } from "./Encyclopedia";

afterEach(cleanup);

describe("dated sources", () => {
  it("says whether a day is the published, saved or written one (decision 510)", () => {
    expect(asOfText({ day: "2021-05-04", basis: "published" })).toMatch(/^published .*2021/);
    expect(asOfText({ day: "2026-11-20", basis: "saved" })).toMatch(/^saved .*2026/);
    expect(asOfText({ day: "2026-12-02", basis: "written" })).toMatch(/^written .*2026/);
  });

  it("shows each source's day in the Sources list", () => {
    const { sources } = pageParts({
      body: "Raft elects a leader [item:i1].",
      citations: [
        {
          type: "item",
          id: "i1",
          itemId: "i1",
          title: "Raft in 2021",
          quote: null,
          shelf: "done",
          asOf: { day: "2021-05-04", basis: "published" },
          capture: null,
        },
      ],
    });
    render(<div>{sources}</div>);
    const list = screen.getByRole("region", { name: "Sources" }).textContent;
    expect(list).toContain(asOfText({ day: "2021-05-04", basis: "published" }));
    expect(list).toContain("Done · published");
  });
});
