/** Asking about your data in Membership, and reading the answer (decision 966). */
import type { DataRequest } from "@library/schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataRequestsSection } from "./DataRequests";
import { emptyApi } from "./testing";

afterEach(cleanup);

const request = (over: Partial<DataRequest>): DataRequest => ({
  id: "r",
  kind: "access",
  words: "",
  createdAt: Date.UTC(2026, 11, 1),
  dueAt: Date.UTC(2027, 0, 1),
  answer: null,
  answeredAt: null,
  ...over,
});

describe("Ask about your data", () => {
  it("lists what was asked, with the answer or the day it is due", async () => {
    const dataRequests = vi.fn(async () => ({
      requests: [
        request({ id: "a" }),
        request({ id: "b", kind: "erasure", answer: "It is gone.", answeredAt: Date.now() }),
      ],
    }));
    render(<DataRequestsSection api={{ ...emptyApi(), dataRequests }} />);
    const rows = within(await screen.findByRole("list", { name: "What you asked" })).getAllByRole(
      "listitem",
    );
    expect(rows[0]?.textContent).toMatch(/Tell me what is kept about me.*at the latest/);
    expect(rows[1]?.textContent).toContain("Answer: It is gone.");
  });

  it("sends a request and shows it; what to change must be said", async () => {
    const askDataRequest = vi.fn(async (asked: { words: string }) =>
      request({ kind: "correction", words: asked.words }),
    );
    const dataRequests = vi.fn(async () => ({ requests: [] }));
    render(<DataRequestsSection api={{ ...emptyApi(), dataRequests, askDataRequest }} />);
    expect(screen.getByLabelText<HTMLTextAreaElement>(/What it is about/).required).toBe(false);
    fireEvent.change(screen.getByLabelText("What you ask"), { target: { value: "correction" } });
    const words = screen.getByLabelText<HTMLTextAreaElement>("What it is about");
    expect(words.required).toBe(true);
    fireEvent.change(words, { target: { value: "One l." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("list")).textContent).toContain("One l.");
    expect(askDataRequest).toHaveBeenCalledWith({ kind: "correction", words: "One l." });
    expect(words.value).toBe("");
    expect(screen.getByRole("status").textContent).toBe("Sent");
  });

  it("says why when it is refused, and keeps what was typed", async () => {
    const askDataRequest = vi.fn(async () => {
      throw new Error("5 of your requests wait for an answer.");
    });
    const dataRequests = vi.fn(async () => ({ requests: [] }));
    render(<DataRequestsSection api={{ ...emptyApi(), dataRequests, askDataRequest }} />);
    const words = screen.getByLabelText<HTMLTextAreaElement>(/What it is about/);
    fireEvent.change(words, { target: { value: "Searches" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("wait for an answer");
    expect(words.value).toBe("Searches");
  });
});
