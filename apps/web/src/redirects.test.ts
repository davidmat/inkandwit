import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { routeTree } from "./routeTree.gen";

async function land(path: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return router.state.location;
}

describe("retired addresses", () => {
  it("send the Queue to the Library's Reading view", async () => {
    const at = await land("/queue");
    expect(at.pathname).toBe("/");
    expect(at.search).toEqual({});
  });

  it("send the Archive page to the Library's Archive tab", async () => {
    const at = await land("/stacks");
    expect(at.pathname).toBe("/");
    expect(at.search).toEqual({ shelf: "stacks" });
  });

  it("send the Library's Reference tab to the Reference section (decision 850)", async () => {
    const at = await land("/?shelf=reference");
    expect(at.pathname).toBe("/reference");
    expect(at.search).toEqual({});
  });

  it("send the Topics and Concept pages to the Encyclopedia", async () => {
    let at = await land("/topics");
    expect(at.pathname).toBe("/encyclopedia");
    expect(at.search).toEqual({ kind: "topic" });
    at = await land("/concepts");
    expect(at.pathname).toBe("/encyclopedia");
    expect(at.search).toEqual({ kind: "concept" });
    // A concept page kept its id in the Encyclopedia.
    at = await land("/concepts/p1");
    expect(at.pathname).toBe("/encyclopedia/p1");
  });
});
