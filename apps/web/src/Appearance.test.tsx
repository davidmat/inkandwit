import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { APPEARANCE_KEY, AppearanceSetting } from "./Appearance";

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("Appearance", () => {
  it("follows the system until a mode is picked", () => {
    render(<AppearanceSetting />);
    expect((screen.getByLabelText("Match system") as HTMLInputElement).checked).toBe(true);
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("offers its three values as radio buttons, joined as one control", () => {
    render(<AppearanceSetting />);
    const values = screen.getAllByRole("radio");
    expect(values.map((value) => value.closest("label")?.textContent)).toEqual([
      "Match system",
      "Light",
      "Dark",
    ]);
    // One element holds the three, which is what draws them side by side (decision 910).
    const holders = new Set(values.map((value) => value.closest(".segments")));
    expect(holders.size).toBe(1);
    expect([...holders][0]).not.toBeNull();
  });

  it("forces dark, then goes back to the system", () => {
    render(<AppearanceSetting />);
    fireEvent.click(screen.getByLabelText("Dark"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe("dark");
    fireEvent.click(screen.getByLabelText("Match system"));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem(APPEARANCE_KEY)).toBeNull();
  });
});
