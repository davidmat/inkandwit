/**
 * Who answers for the data, as the privacy policy and the terms name them (milestone 20, decision
 * 967). A name and an address are facts of the person who runs the site, so they come from the
 * deploy (`VITE_CONTROLLER_NAME` and `VITE_CONTACT_EMAIL`, from the repository's variables) and are
 * never in this repository. The name is a person's own, never a business name, since the policy says
 * that a private person answers (decision 976). Until both are set, the pages say how to reach the owner without them.
 *
 * The country whose law the terms are under is such a fact too (decision 873): it is the one the
 * owner lives in, named by `VITE_CONTROLLER_COUNTRY` and by itself, since a country identifies
 * nobody. Until it is set, the terms say "the country where the owner lives".
 *
 * The landing page says who runs Ink & Wit from the same two facts (decision 1958): the country on
 * its first screen and in its foot, and the name once, among its plain answers. Until they are set
 * it says "one person" and no more.
 *
 * The landing page and the support page are in every language (decision 1920), so what is written
 * into them is translated too (decision 1964): their marks' words are in `controller-words.json`,
 * which the translations read, and a fact stands in them in an element that no language changes.
 */
import type { Plugin } from "vite";
import forms from "./controller-words.json";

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

/**
 * The country the deploy names, as it reads after "the law of" ("Belgium", "the Netherlands"), or
 * null while there is none. Letters, spaces, hyphens and apostrophes only, so a slip of the hand
 * never becomes a sentence of the terms.
 */
export function countryOf(env: Record<string, string | undefined>): string | null {
  const country = env.VITE_CONTROLLER_COUNTRY?.trim() ?? "";
  if (!country) return null;
  if (country.length > 60 || !/^\p{L}+(?:[ '’-]\p{L}+)*$/u.test(country)) {
    console.warn('The terms name no country: set its name alone, as in "the law of …".');
    return null;
  }
  return country;
}

export const escaped = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const mail = ({ email }: Controller) => `<a href="mailto:${escaped(email)}">${escaped(email)}</a>`;

/** What each mark in a page becomes. */
const WORDS: Record<string, (controller: Controller | null, country: string | null) => string> = {
  who: (c) =>
    c
      ? `The controller, who decides what is done with your data and answers for it, is ${escaped(c.name)}, a private person and not a company, called the owner on this page. Write to ${mail(c)}.`
      : "The controller, who decides what is done with your data and answers for it, is the one person who runs inkandwit.app, called the owner on this page.",
  contact: (c) =>
    c
      ? `With a question, or to use one of your rights, write to ${mail(c)}. A member can also ask in the app, under Your data in Membership.`
      : "A member asks in the app, under Your data in Membership. With another question, write to the owner if you know them, or ask a member you know to pass it on. There is no public contact address yet.",
  // The page for the owner of a site that the app reads (issue #1176).
  bot: (c) =>
    c
      ? `Write to ${mail(c)}. Name your site and what you would like to change.`
      : "There is no public address yet. What is written above works without one.",
  // Only the privacy policy has this one: what becomes of a letter to the address it names.
  // Mail to the app's own domain is forwarded by Cloudflare (decision 976); any other address is not.
  letters: (c) =>
    c
      ? `${c.email.toLowerCase().endsWith("@inkandwit.app") ? "What you write there goes through Cloudflare’s e-mail service to the owner’s own mailbox. It" : "What you write there"} is used to answer you, and for nothing else.`
      : "",
  law: (_c, country) =>
    country
      ? `The law of ${escaped(country)}, where the owner lives, applies to these terms.`
      : "The law of the country where the owner lives applies to these terms.",
};

/**
 * The words of the marks on the pages that are in every language (decision 1964), each in every
 * form it takes, the one that names the most first: `{country}`, `{name}` and `{mail}` are the
 * deploy's facts, and a form is taken when the deploy names all of its own.
 *
 * - `support`: the support page, whose address the App Store shows (decision 1250).
 * - The landing page's three (decision 1958). `runs` stands under the cover, straight after "Free
 *   while it is small.", and stays there: in several languages its translation refers back to
 *   that sentence ("It is run by…"). `owner` is "Who runs it" among the plain answers, the one
 *   place on that page with the name; `foot` opens the foot's note.
 */
const FORMS: Readonly<Record<string, readonly string[]>> = forms;

/**
 * Stands on each side of words written into a page that is in every language. A comment ends a
 * sentence for the translations, as the mark itself does in the page's source, so the words are a
 * message of their own and the sentence beside them is found as it was written. The step that
 * makes the other languages takes the edges out again (`languages.ts`).
 */
export const EDGE = "<!--|-->";

/**
 * A fact of the deploy in a sentence that is translated: it stands in an element that no
 * translation changes, so the sentence is the same message whoever runs the site, and wherever.
 * A person's name stays so in the page. A country's is marked, and the step that makes the other
 * languages gives it in the page's own where it knows the country (`countryIn` in `languages.ts`).
 */
const fact = (text: string, kind = "") =>
  `<span translate="no"${kind && ` data-fact="${kind}"`}>${escaped(text)}</span>`;

/** A country as `fact` wrote it, with its name as the deploy gave it. */
export const COUNTRY = /<span translate="no" data-fact="country">([^<]*)<\/span>/g;

/** The words of a mark that has forms, or undefined for a mark of `WORDS`. */
function inEveryLanguage(
  name: string,
  controller: Controller | null,
  country: string | null,
): string | undefined {
  const all = FORMS[name];
  if (!all) return undefined;
  const facts: Record<string, string | null> = {
    country: country && fact(country, "country"),
    name: controller && fact(controller.name),
    mail: controller && mail(controller),
  };
  const asked = (form: string) => [...form.matchAll(/\{(\w+)\}/g)].map(([, at]) => at as string);
  const form = all.find((form) => asked(form).every((at) => facts[at]));
  if (form === undefined)
    throw new Error(`The mark "controller: ${name}" has no form without a fact`);
  // The name stays on one line (docs/brand.md).
  const words = escaped(form)
    .replaceAll("Ink &amp; Wit", "Ink&nbsp;&amp;&nbsp;Wit")
    .replace(/\{(\w+)\}/g, (_whole, at: string) => facts[at] as string);
  return `${EDGE}${words}${EDGE}`;
}

/** Writes the controller into a page, where it has `<!-- controller: who -->` or another name of `WORDS`. */
export function withController(
  html: string,
  controller: Controller | null,
  country: string | null = null,
): string {
  return html.replace(/<!-- controller: (\w+) -->/g, (_mark, name: string) => {
    const translated = inEveryLanguage(name, controller, country);
    if (translated !== undefined) return translated;
    const words = WORDS[name];
    if (!words) throw new Error(`No words for the mark "controller: ${name}"`);
    return words(controller, country);
  });
}

export const controllerPlugin = (): Plugin => ({
  name: "controller",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => withController(html, controllerOf(process.env), countryOf(process.env)),
  },
});
