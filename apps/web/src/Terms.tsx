/**
 * Where the terms of use and the privacy policy are (milestone 19, criterion 21): pages of the
 * landing site, the same for every environment. They are named where an account is made, and
 * kept under Account in Membership.
 */
import { config } from "./config";

export const TERMS = "https://inkandwit.app/terms";
export const PRIVACY = "https://inkandwit.app/privacy";
/**
 * The landing page of this environment, which says what Ink & Wit is: who comes to the sign-in card
 * from a link or a store has no other way to find out (decision 1955).
 */
export const ABOUT = config.siteUrl;

const outside = { rel: "noopener noreferrer", target: "_blank" } as const;

/** The last quiet line of the sign-in card: what the place is, and the two legal pages. */
export function TermsLinks() {
  return (
    <p className="muted terms-line sign-in-help">
      <small>
        <a href={ABOUT} {...outside}>
          About Ink &amp; Wit
        </a>{" "}
        ·{" "}
        <a href={TERMS} {...outside}>
          Terms of use
        </a>{" "}
        ·{" "}
        <a href={PRIVACY} {...outside}>
          Privacy policy
        </a>
      </small>
    </p>
  );
}

/** One line with both. `joining` is said to a person about to make their account. */
export function TermsLine({ joining = false }: { joining?: boolean }) {
  return (
    <p className="muted terms-line">
      <small>
        {joining
          ? "You must be 18 or older. Making an account means agreeing to the "
          : "Your membership is under the "}
        <a href={TERMS} {...outside}>
          terms of use
        </a>
        . The{" "}
        <a href={PRIVACY} {...outside}>
          privacy policy
        </a>{" "}
        says what is kept and who can see it.
      </small>
    </p>
  );
}
