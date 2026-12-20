import type { AiSetting, AiSettings } from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminPage, Invites, modelOption, rankedModels } from "./Admin";
import { emptyApi } from "./testing";

afterEach(cleanup);

const chat = (model: string): AiSetting => ({
  kind: "chat",
  model,
  price: { input: 0.35, output: 0.55 },
});
const embedding = (model: string): AiSetting => ({
  kind: "embedding",
  model,
  protocol: "workers-ai",
  dimensions: 1024,
  minSimilarity: 0.49,
  price: { input: 0.012, output: 0 },
});

function settings(over: Partial<AiSettings> = {}): AiSettings {
  return {
    workloads: [
      {
        workload: "summarise",
        kind: "chat",
        current: chat("small-model"),
        default: chat("small-model"),
        changed: null,
      },
      {
        workload: "embed",
        kind: "embedding",
        current: embedding("embed-a"),
        default: embedding("embed-a"),
        changed: null,
      },
    ],
    catalogue: [
      {
        model: "small-model",
        label: "Small model",
        provider: "Workers AI",
        kind: "chat",
        price: { input: 0.35, output: 0.55 },
        note: "Scored 0.93",
      },
      {
        model: "big-model",
        label: "Big model",
        provider: "Provider",
        kind: "chat",
        price: { input: 2, output: 10 },
      },
      {
        model: "embed-a",
        label: "Embed A",
        provider: "Workers AI",
        kind: "embedding",
        protocol: "workers-ai",
        dimensions: 1024,
        minSimilarity: 0.49,
        price: { input: 0.012, output: 0 },
      },
      {
        model: "embed-b",
        label: "Embed B",
        provider: "Workers AI",
        kind: "embedding",
        protocol: "workers-ai",
        dimensions: 1024,
        minSimilarity: 0.5,
        price: { input: 0.012, output: 0 },
      },
      {
        model: "embed-small",
        label: "Embed small",
        provider: "Workers AI",
        kind: "embedding",
        protocol: "workers-ai",
        dimensions: 768,
        minSimilarity: 0.5,
        price: { input: 0.01, output: 0 },
      },
    ],
    embedDimensions: 1024,
    reembed: null,
    ...over,
  };
}

describe("admin page", () => {
  it("shows each feature with its model, and saves a model picked from the catalogue at its price", async () => {
    const setAiSetting = vi.fn(async () => settings());
    render(
      <AdminPage
        api={{ ...emptyApi(), aiSettings: vi.fn(async () => settings()), setAiSetting }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Summaries and Topics" });
    expect(within(section).getByText("Small model", { selector: "strong" })).toBeTruthy();
    expect(within(section).getByText("Scored 0.93")).toBeTruthy();
    const save = within(section).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(within(section).getByLabelText("Model"), { target: { value: "big-model" } });
    fireEvent.change(within(section).getByLabelText("Fallback"), {
      target: { value: "small-model" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(setAiSetting).toHaveBeenCalledWith("summarise", {
        kind: "chat",
        model: "big-model",
        fallback: "small-model",
        price: { input: 2, output: 10 },
      }),
    );
  });

  it("takes a model that is not in the catalogue by name", async () => {
    const setAiSetting = vi.fn(async () => settings());
    render(
      <AdminPage
        api={{ ...emptyApi(), aiSettings: vi.fn(async () => settings()), setAiSetting }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Summaries and Topics" });
    fireEvent.change(within(section).getByLabelText("Model"), { target: { value: "__other" } });
    fireEvent.change(within(section).getByLabelText("Model name"), {
      target: { value: "provider/newest" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(setAiSetting).toHaveBeenCalledWith(
        "summarise",
        expect.objectContaining({ model: "provider/newest" }),
      ),
    );
  });

  it("keeps Another model… when it is picked in the moment after the page is drawn", async () => {
    render(<AdminPage api={{ ...emptyApi(), aiSettings: vi.fn(async () => settings()) }} />);
    // Go on in the microtask after the page is drawn, before React ran the effects of that draw:
    // `findByRole` waits a timer longer, which nearly always lets them run first. When it did
    // not, the picker's first effect put the list back and the test above found no name field.
    const section = await new Promise<HTMLElement>((resolve) => {
      const look = () => {
        const found = screen.queryByRole("region", { name: "Summaries and Topics" });
        if (!found) return;
        observer.disconnect();
        resolve(found);
      };
      const observer = new MutationObserver(look);
      observer.observe(document.body, { childList: true, subtree: true });
      look();
    });
    fireEvent.change(within(section).getByLabelText("Model"), { target: { value: "__other" } });
    expect(within(section).getByLabelText("Model name")).toBeTruthy();
  });

  it("warns that a new embedding model re-embeds the library, refuses one of the wrong size, and shows progress", async () => {
    const setAiSetting = vi.fn(async () =>
      settings({
        reembed: {
          model: "embed-b",
          done: 12,
          total: 40,
          running: true,
          startedAt: 1,
          finishedAt: null,
        },
      }),
    );
    render(
      <AdminPage
        api={{ ...emptyApi(), aiSettings: vi.fn(async () => settings()), setAiSetting }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Search by meaning" });
    const model = within(section).getByLabelText("Model");

    fireEvent.change(model, { target: { value: "embed-small" } });
    expect((await within(section).findByRole("alert")).textContent).toMatch(/768 dimensions/);

    fireEvent.change(model, { target: { value: "embed-b" } });
    expect((await within(section).findByRole("note")).textContent).toMatch(
      /re-embeds every library/,
    );
    fireEvent.click(within(section).getByRole("button", { name: "Save and re-embed the library" }));
    await waitFor(() => expect(setAiSetting).toHaveBeenCalled());
    expect((await screen.findByRole("status", { name: "Re-embedding" })).textContent).toMatch(
      /12 of 40/,
    );
  });

  it("resets a changed feature to its default", async () => {
    const changed = settings();
    const first = changed.workloads[0];
    if (first) {
      first.current = chat("big-model");
      first.changed = { at: Date.UTC(2026, 11, 8), by: "u1" };
    }
    const resetAiSetting = vi.fn(async () => settings());
    render(
      <AdminPage api={{ ...emptyApi(), aiSettings: vi.fn(async () => changed), resetAiSetting }} />,
    );
    const section = await screen.findByRole("region", { name: "Summaries and Topics" });
    fireEvent.click(within(section).getByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(resetAiSetting).toHaveBeenCalledWith("summarise"));
    await waitFor(() => expect(within(section).queryByText(/changed/)).toBeNull());
  });
});

describe("about this build", () => {
  it("shows no build commits on the admin page either (decision 601)", async () => {
    render(<AdminPage api={{ ...emptyApi(), aiSettings: vi.fn(async () => settings()) }} />);
    await screen.findByRole("heading", { name: "Background jobs" });
    expect(screen.queryByText("About this build")).toBeNull();
    expect(screen.queryByText(/commit/i)).toBeNull();
  });
});

describe("trying web search", () => {
  const search: AiSetting = {
    kind: "search",
    model: "exa",
    limit: 8,
    price: { input: 7000, output: 0 },
  };
  const withSearch = () =>
    settings({
      workloads: [
        { workload: "websearch", kind: "search", current: search, default: search, changed: null },
      ],
      catalogue: [
        {
          model: "exa",
          label: "Exa",
          provider: "Web search (AI Gateway)",
          kind: "search",
          limit: 8,
          price: { input: 7000, output: 0 },
        },
      ],
    });

  it("runs one search and shows what the provider answered, or why it failed", async () => {
    const tryWebSearch = vi
      .fn()
      .mockResolvedValueOnce({
        provider: "exa",
        query: "queues",
        ok: true,
        results: [{ url: "https://a.example/one", title: "Queues, explained" }],
        error: null,
      })
      .mockResolvedValueOnce({
        provider: "exa",
        query: "queues",
        ok: false,
        results: [],
        error: "web search failed (400): no key",
      });
    render(
      <AdminPage
        api={{ ...emptyApi(), aiSettings: vi.fn(async () => withSearch()), tryWebSearch }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Web search" });
    expect(within(section).getByText("Exa", { selector: "strong" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Try a search"), { target: { value: "queues" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const result = await screen.findByRole("status", { name: "Search result" });
    expect(tryWebSearch).toHaveBeenCalledWith("queues");
    expect(within(result).getByText("exa answered with 1 result:")).toBeTruthy();
    expect(within(result).getByRole("link", { name: "Queues, explained" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("status", { name: "Search result" })).getByText(
          "exa failed: web search failed (400): no key",
        ),
      ).toBeTruthy(),
    );
  });
});

describe("invites on the admin page", () => {
  const open = {
    id: "i1",
    note: "for Ada",
    email: null,
    sent: false,
    invitedBy: "Owner",
    createdAt: 1,
    expiresAt: Date.now() + 86_400_000,
    usedAt: null,
    usedBy: null,
    revoked: false,
  };

  it("creates an invite and shows its link once, then lists it with a way to withdraw it", async () => {
    let list = [] as (typeof open)[];
    const createInvite = vi.fn(async () => {
      list = [open];
      return { invite: open, link: "https://library.test/register#invite=abc" };
    });
    const revokeInvite = vi.fn(async () => {
      list = [{ ...open, revoked: true }];
      return list[0] as typeof open;
    });
    render(
      <Invites
        api={{
          ...emptyApi(),
          invites: vi.fn(async () => ({ invites: list })),
          createInvite,
          revokeInvite,
        }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Invites" });
    fireEvent.change(within(section).getByLabelText("For (optional)"), {
      target: { value: "for Ada" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Create invite" }));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith({ note: "for Ada", days: 7 }));
    expect((await within(section).findByTestId("invite-link")).textContent).toBe(
      "https://library.test/register#invite=abc",
    );
    expect(await within(section).findByText(/for Ada · Open until/)).toBeTruthy();

    fireEvent.click(within(section).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(revokeInvite).toHaveBeenCalledWith("i1"));
    expect(await within(section).findByText("for Ada · Withdrawn")).toBeTruthy();
    // The link is gone with it.
    expect(within(section).queryByTestId("invite-link")).toBeNull();
  });

  it("shows who used an invite", async () => {
    render(
      <Invites
        api={{
          ...emptyApi(),
          invites: vi.fn(async () => ({
            invites: [{ ...open, usedAt: 5, usedBy: "Ada" }],
          })),
        }}
      />,
    );
    expect(await screen.findByText("for Ada · Used by Ada")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull();
  });
});

describe("the model picker", () => {
  it("lists a workload's models best first, with score and price, unscored ones last by price", () => {
    const chat = (model: string, input: number, scores?: Record<string, number>) => ({
      model,
      label: model,
      provider: "P",
      kind: "chat" as const,
      price: { input, output: input * 5 },
      ...(scores ? { scores } : {}),
    });
    const catalogue = [
      chat("cheap-unscored", 0.1),
      chat("good", 2, { summarise: 0.96, relate: 0.9 }),
      chat("dear-unscored", 5),
      chat("fair", 0.1, { summarise: 0.89, relate: 0.95 }),
    ];
    expect(rankedModels(catalogue, "chat", "summarise").map((m) => m.model)).toEqual([
      "good",
      "fair",
      "cheap-unscored",
      "dear-unscored",
    ]);
    expect(rankedModels(catalogue, "chat", "relate")[0]?.model).toBe("fair");
    expect(modelOption(catalogue[1] as never, "summarise")).toBe(
      "good (P) · scored 0.96 · $2 in, $10 out per M tokens",
    );
    expect(modelOption(catalogue[0] as never, "summarise")).toBe(
      "cheap-unscored (P) · not scored · $0.1 in, $0.5 out per M tokens",
    );
  });
});
