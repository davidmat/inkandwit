/**
 * Appearance (decision 195): follow the system, or force light or dark on this browser.
 * index.html applies the stored choice before the first paint; this control changes it live.
 */
import { useState } from "react";

export type AppearanceChoice = "system" | "light" | "dark";

export const APPEARANCE_KEY = "library-appearance";

const CHOICES: [AppearanceChoice, string][] = [
  ["system", "Match system"],
  ["light", "Light"],
  ["dark", "Dark"],
];

export function readAppearance(): AppearanceChoice {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function applyAppearance(choice: AppearanceChoice) {
  try {
    if (choice === "system") localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, choice);
  } catch {
    // Storage can be off (private windows); the choice then lasts for this page only.
  }
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  // The browser bar's colour follows (index.html's theme-color, one per colour scheme).
  for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[data-theme-color]")) {
    const scheme = meta.dataset.themeColor;
    meta.media =
      choice === "system"
        ? `(prefers-color-scheme: ${scheme})`
        : scheme === choice
          ? "all"
          : "not all";
  }
}

export function AppearanceSetting() {
  const [choice, setChoice] = useState<AppearanceChoice>(readAppearance);
  return (
    <fieldset aria-label="Appearance">
      <legend>Appearance</legend>
      {/* Values side by side, the chosen one filled, as in the reader's menu (decision 910). */}
      <span className="segments">
        {CHOICES.map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="appearance"
              value={value}
              checked={choice === value}
              onChange={() => {
                setChoice(value);
                applyAppearance(value);
              }}
            />
            {label}
          </label>
        ))}
      </span>
      <p>
        <small>Saved on this browser.</small>
      </p>
    </fieldset>
  );
}
