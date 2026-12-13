import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api";
import { ApiCommitMark } from "./BuildInfo";

afterEach(cleanup);

describe("ApiCommitMark", () => {
  it("marks the page with the API's commit for the deploy check, and shows nothing (decision 601)", async () => {
    const fetchMock = vi.fn(async (_request: Request) =>
      Response.json({ status: "ok", commit: "abc1234", environment: "staging" }),
    );
    const api = createApi("https://api.example.test", undefined, fetchMock);
    const { container } = render(<ApiCommitMark api={api} />);
    await vi.waitFor(() => expect(document.documentElement.dataset.apiCommit).toBe("abc1234"));
    expect(container.textContent).toBe("");
    expect(fetchMock.mock.calls[0]?.[0].url).toBe("https://api.example.test/health");
  });
});
