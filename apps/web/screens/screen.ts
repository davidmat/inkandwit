/** What a screen of the harness is, and the states it can be drawn in. */
import type { Page } from "playwright";

export type State =
  | "ready"
  | "empty"
  | "loading"
  | "error"
  | "signed-out"
  | "offline"
  /** Signed in to an account that is not an admin's. */
  | "member"
  /** Signed out, and signing in finds an account its member deleted and can still keep. */
  | "leaving"
  /** Signed in to a member's account that signs in with Google alone. */
  | "google"
  /** The Reading shelf is read through, and the library holds the rest. */
  | "nothing-to-read"
  /** The library can be read, and takes no change: the day's limit, no room, a move. */
  | "refused";

export interface Screen {
  name: string;
  path: string;
  states: State[];
  /** Something to do once the page is drawn, such as opening a dialog. */
  act?: (page: Page) => Promise<void>;
}

/** The tab's title at an address of the harness. */
export type Title = [path: string, title: string | RegExp];

/** A screen with a state that has nobody signed in, so it is drawn without the app's shell. */
export const hasSignedOutState = (screen: Screen) =>
  screen.states.some((state) => state === "signed-out" || state === "leaving");
