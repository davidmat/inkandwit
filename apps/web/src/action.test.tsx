import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAction } from "./action";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";

afterEach(() => {
  cleanup();
  clearNotices();
});

let answer: () => Promise<void> = async () => {};

function Page({ say }: { say: "notice" | "here" }) {
  const { run, busy, failed } = useAction({ say });
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void run(() => answer())}>
        Go
      </button>
      {failed ? <p role="alert">{failed}</p> : null}
      <Notices />
    </>
  );
}

const press = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
  });
const notices = () => [...document.querySelectorAll(".notice-card p")].map((p) => p.textContent);

describe("useAction (#868)", () => {
  it("says a page's failure in one notice that stays, and takes it away when it works", async () => {
    render(<Page say="notice" />);
    answer = () => Promise.reject(new Error("Could not answer just now."));
    await press();
    await press();
    expect(notices()).toEqual(["Could not answer just now."]);
    expect(screen.queryByRole("alert")).toBeNull();
    answer = async () => {};
    await press();
    expect(notices()).toEqual([]);
  });

  it("gives a form the sentence to draw beside itself, cleared by the next try", async () => {
    render(<Page say="here" />);
    answer = () => Promise.reject(new Error("That address is taken."));
    await press();
    expect(screen.getByRole("alert").textContent).toBe("That address is taken.");
    expect(notices()).toEqual([]);
    let done = () => {};
    answer = () => new Promise((resolve) => (done = resolve));
    await press();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Go" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => done());
    expect((screen.getByRole("button", { name: "Go" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
