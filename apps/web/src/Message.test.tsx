// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { Message } from "./Message";
import { emptyApi } from "./testing";

const stubApi = (over: Partial<Api>): Api => ({ ...emptyApi(), ...over });

afterEach(cleanup);

const message = (id: string, title: string) => ({
  id,
  title,
  words: "See https://inkandwit.app/privacy. Thanks!",
  createdAt: Date.now(),
});

describe("a message from the admin (#760)", () => {
  it("is shown until it is put away, and then the next one", async () => {
    const putAnnouncementAway = vi
      .fn()
      .mockResolvedValueOnce(message("two", "Second"))
      .mockResolvedValueOnce(null);
    render(
      <Message
        api={stubApi({ announcement: async () => message("one", "First"), putAnnouncementAway })}
      />,
    );
    await screen.findByText("First");
    expect(screen.getByRole("link").getAttribute("href")).toBe("https://inkandwit.app/privacy");
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await screen.findByText("Second");
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(putAnnouncementAway.mock.calls).toEqual([["one"], ["two"]]);
    await vi.waitFor(() => expect(screen.queryByRole("region")).toBeNull());
  });

  it("shows nothing when there is none, or no answer", async () => {
    const announcement = vi.fn(async () => {
      throw new Error("offline");
    });
    const { container } = render(<Message api={stubApi({ announcement })} />);
    await vi.waitFor(() => expect(announcement).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
