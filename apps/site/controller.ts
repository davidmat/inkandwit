/**
 * Who answers for the data, as the privacy policy and the terms name them (milestone 20, decision
 * 967). A name and an address are facts of the person who runs the site, so they come from the
 * deploy (`VITE_CONTROLLER_NAME` and `VITE_CONTACT_EMAIL`, from the repository's variables) and are
 * never in this repository. Until both are set, the pages say how to reach the owner without them.
 */
import type { Plugin } from "vite";

export interface Controller {
  name: string;
  email: string;
}

/** The controller the deploy names, or null while a part of it is missing or is no address. */
export function controllerOf(env: Record<string, string | undefined>): Controller | null {
  const name = env.VITE_CONTROLLER_NAME?.trim() ?? "";
  const email = env.VITE_CONTACT_EMAIL?.trim() ?? "";
  if (!name && !email) return null;
  // Half of it, or a typing mistake, is said in the deploy's log and never shown as an address.
  if (!name || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) {
    console.warn("The pages name no controller: set both a name and an e-mail address.");
    return null;
  }
  return { name, email };
}

const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const mail = ({ email }: Controller) => `<a href="mailto:${escaped(email)}">${escaped(email)}</a>`;

/** What each mark in a page becomes. */
const WORDS: Record<string, (controller: Controller | null) => string> = {
  who: (c) =>
    c
      ? `The controller, who decides what is done with your data and answers for it, is ${escaped(c.name)}, called the owner on this page. Write to ${mail(c)}.`
      : "The controller, who decides what is done with your data and answers for it, is the one person who runs inkandwit.app, called the owner on this page.",
  contact: (c) =>
    c
      ? `With a question, or to use one of your rights, write to ${mail(c)}. A member can also ask in the app, under Your data in Membership.`
      : "A member asks in the app, under Your data in Membership. With another question, write to the owner if you know them, or ask the member who invited you to pass it on. There is no public contact address yet.",
};

/** Writes the controller into a page, where it has `<!-- controller: who -->` or `contact`. */
export function withController(html: string, controller: Controller | null): string {
  return html.replace(/<!-- controller: (\w+) -->/g, (_mark, name: string) => {
    const words = WORDS[name];
    if (!words) throw new Error(`No words for the mark "controller: ${name}"`);
    return words(controller);
  });
}

export const controllerPlugin = (): Plugin => ({
  name: "controller",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => withController(html, controllerOf(process.env)),
  },
});
