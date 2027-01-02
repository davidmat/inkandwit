/** What this app calls itself when it reads somebody else's site (issue #1176). */

/** The name a robots.txt addresses it by. Sites have rules under this name, so it stays. */
export const ROBOT = "LibraryBot";

/**
 * What every such request says it is, with the page that tells a site's owner what reads it and
 * how to turn it away (`apps/site/bot.html`).
 */
export const USER_AGENT = `Mozilla/5.0 (compatible; ${ROBOT}/1.0; +https://inkandwit.app/bot)`;
