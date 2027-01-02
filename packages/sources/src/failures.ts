/**
 * Why a source could not be read, in the app's own sentences (decisions 906 and 1624): a member is
 * shown these and no others, never a status number or a program's words.
 */
export const SOURCE_FAILURES = {
  host: "This address is not on the public web.",
  unanswered: "The site did not answer.",
  slow: "The site took too long to answer.",
  missing: "There is no feed at this address.",
  refused: "The site does not let its feed be read.",
  busy: "The site asks for some time before its feed is read again.",
  error: "The site answered with an error.",
  size: "The feed is too large to read.",
  page: "This address holds a page, not a feed.",
  damaged: "The feed is damaged and could not be read.",
  /** A check that was given up on, more than once. */
  lost: "The feed takes too long to read.",
  /** A fault of ours. */
  ours: "The feed could not be read just now.",
  unsupported: "This kind of source can no longer be followed.",
} as const;
export type SourceFailure = keyof typeof SOURCE_FAILURES;
