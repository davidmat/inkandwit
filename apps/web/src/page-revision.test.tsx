/**
 * An earlier revision of a page (#1024), what a number in the text stands for (#1025), the
 * sentences to check (#1015), links in the text (#1019) and why a comment waits (#1023).
 */
import type { Page } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE, PAGE_BEFORE, PAGE_NOW } from "../screens/encyclopedia/fixtures";
import { type Api, ApiError } from "./api";
import { EncyclopediaPage, PageBody } from "./Encyclopedia";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { PageRevisionView } from "./PageRevisionView";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  clearNotices();
});

const showRevision = (over: Partial<Api> = {}, revision = 2) => {
  const go = vi.fn();
  const api: Api = { ...emptyApi(), pageVersion: vi.fn(async () => PAGE_BEFORE), ...over };
  const view = render(
    <>
      <PageRevisionView api={api} pageId="pg1" revision={revision} go={go} />
      <Notices />
    </>,
  );
  return { ...view, api, go };
};

const showPage = (over: Partial<Page> = {}) => {
  const api: Api = { ...emptyApi(), page: vi.fn(async () => ({ ...PAGE, ...over })) };
  return render(<EncyclopediaPage api={api} pageId="pg1" />);
};

describe("a revision of a page", () => {
  it("shows what it said, what it added and what it took away", async () => {
    const { container, api } = showRevision();
    await screen.findByRole("heading", { level: 1, name: "Agent scaffolding" });
    expect(api.pageVersion).toHaveBeenCalledWith("pg1", 2);
    expect([...container.querySelectorAll("ins")].map((e) => e.textContent?.trim())).toEqual([
      "The revisit argues the scaffolding is the domain knowledge the essay warned about.",
    ]);
    expect(
      within(screen.getByRole("region", { name: "Taken away" })).getByText(
        "Whether any of it will last is not settled in your reading.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the page" }).getAttribute("href")).toBe(
      "/encyclopedia/pg1",
    );
  });

  it("is put back, which leads to the page with an Undo", async () => {
    const undo = vi.fn(async () => {});
    const restored = {
      ...PAGE,
      revisions: [{ ...PAGE.revisions[0], activityId: "ac9" }],
    } as Page;
    const { api, go } = showRevision({
      restorePageVersion: vi.fn(async () => restored),
      undo: undo as unknown as Api["undo"],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Put this revision back" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/encyclopedia/pg1"));
    expect(api.restorePageVersion).toHaveBeenCalledWith("pg1", 2);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith("ac9"));
  });

  it("says why it cannot be put back, and stays", async () => {
    const { go } = showRevision({
      restorePageVersion: async () => {
        throw new ApiError(409, "This page was retired.");
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Put this revision back" }));
    expect((await screen.findAllByText("This page was retired.")).length).toBeGreaterThan(0);
    expect(go).not.toHaveBeenCalled();
  });

  it("offers no way back to what the page says now, and marks nothing in the first one", async () => {
    const { container } = showRevision({ pageVersion: async () => PAGE_NOW }, 1);
    await screen.findByText(/This is what the page says now/);
    expect(screen.queryByRole("button", { name: "Put this revision back" })).toBeNull();
    expect(container.querySelector("ins")).toBeNull();
  });

  it("says that something of it is left out", async () => {
    showRevision({ pageVersion: async () => ({ ...PAGE_BEFORE, withheld: true }) });
    await screen.findByText(/something you deleted since is left out/);
  });
});

describe("a number in a page's text", () => {
  it("shows the passage it stands for, and leads to it in the reader", async () => {
    showPage();
    fireEvent.click(await screen.findByRole("link", { name: /^Source 5:/ }));
    const panel = screen.getByRole("dialog", { name: "Source 5" });
    expect(panel.textContent).toContain("Every action an agent takes should be logged.");
    expect(panel.textContent).toContain("In its own words");
    expect(
      within(panel).getByRole("link", { name: "Open in the reader" }).getAttribute("href"),
    ).toBe("/items/t1#words-Every%20action%20an%20agent%20takes%20should%20be%20logged.");
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Source 5" })).toBeNull();
  });

  it("does not pass a key point off as the item's words", async () => {
    showPage();
    fireEvent.click(await screen.findByRole("link", { name: /^Source 1:/ }));
    const panel = screen.getByRole("dialog", { name: "Source 1" });
    expect(panel.textContent).toContain("A key point, in the Librarian's words");
    expect(
      within(panel).getByRole("link", { name: "Open in the reader" }).getAttribute("href"),
    ).toBe("/items/a1");
  });

  it("is a link like any other with a key held", async () => {
    showPage();
    fireEvent.click(await screen.findByRole("link", { name: /^Source 1:/ }), { metaKey: true });
    expect(screen.queryByRole("dialog", { name: "Source 1" })).toBeNull();
  });

  it("has the passage of its own place when an item is cited twice", () => {
    const { container } = render(
      <PageBody
        body="One. [item:t1] Two. [item:t1] Three. [item:t1]"
        citations={PAGE.citations
          .filter((c) => c.id === "t1")
          .map((c) => ({
            ...c,
            passages: [
              { quote: "First", verbatim: true },
              null,
              { quote: "Third", verbatim: true },
            ],
          }))}
      />,
    );
    expect(
      [...container.querySelectorAll("sup.cite a")].map((a) => a.getAttribute("href")),
    ).toEqual(["/items/t1#words-First", "/items/t1", "/items/t1#words-Third"]);
  });
});

describe("a page's text and its rail", () => {
  it("links the first mention of a page it is linked to", () => {
    const { container } = render(
      <PageBody
        body="Durable Objects hold state. [item:t1] Durable Objects wake again. [item:t1]"
        citations={[]}
        links={[{ id: "pg3", title: "Durable Objects" }]}
      />,
    );
    expect(
      [...container.querySelectorAll('a[href^="/encyclopedia/"]')].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["/encyclopedia/pg3"]);
  });

  it("lists the sentences to check, and begins a comment on one", async () => {
    showPage();
    const rail = await screen.findByRole("region", { name: "To check" });
    expect(rail.textContent).toContain("Its sources say it in quite other words.");
    expect(rail.textContent).not.toContain("[item:");
    fireEvent.click(within(rail).getByRole("button", { name: /^Comment on/ }));
    expect(await screen.findByText(/^On the passage/)).toBeTruthy();
  });

  it("says nothing of a page that was not looked at", async () => {
    showPage({ doubts: null });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "To check" })).toBeNull();
  });

  it("says why a comment has no answer yet", async () => {
    const waiting = { ...PAGE.comments[0], state: "open", waits: "resting" };
    showPage({ comments: [waiting] as Page["comments"] });
    await screen.findByText(/the Librarian is resting/);
  });
});
