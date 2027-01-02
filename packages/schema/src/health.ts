import { z } from "zod";

/** Response of `GET /health`. Shared by the API and every client. */
export const Health = z.object({
  status: z.literal("ok"),
  /** Git commit the running build was made from, or "local" in development. */
  commit: z.string().min(1),
  /** Deployment environment name: local, staging or production. */
  environment: z.enum(["local", "staging", "production"]),
});

export type Health = z.infer<typeof Health>;

/**
 * An error the web app did not expect (`POST /client-errors`, decision 1273), in names of the
 * program's own: never the error's words, an id or an address.
 */
export const ClientError = z.object({
  /** The error's class, such as `TypeError`. */
  kind: z.string().regex(/^[A-Z][A-Za-z0-9]{1,40}$/),
  /** The route it happened on, as the router names it, such as `/items/$itemId`. */
  place: z
    .string()
    .max(80)
    .regex(/^(\/\$?[A-Za-z][A-Za-z-]{0,30})*\/?$/),
  /** The built file, line and column it came from; empty when not known. */
  frame: z.string().regex(/^([\w-]{1,60}\.js:\d{1,7}:\d{1,7})?$/),
});
export type ClientError = z.infer<typeof ClientError>;

/**
 * What the iPhone app reports when it fails (decision 1390), each with the places it can name. Both
 * are names of the program's own: the app's Swift has them generated from here, so a title, an
 * address or an error's words cannot be given as one. An answer's place is its route in the
 * contract, such as `GET /items/{id}`.
 */
export const APP_FAULTS = {
  /** An answer of the API the app could not read. */
  answer: [],
  /** A text that was not on the page ten seconds after it was handed over. */
  text: ["item", "entry", "page"],
  /** The library could not be opened: one in memory in its place, or one begun anew. */
  library: ["memory", "anew"],
  /** A change a member made that the API refused for good. */
  change: [
    "move",
    "delete",
    "restore",
    "opened",
    "place",
    "playing",
    "heard",
    "highlight",
    "capture",
    "removeHighlight",
    "addNote",
    "editNote",
    "removeNote",
    "readEntry",
    "readEntries",
    "readThese",
    "saveEntry",
    "draft",
    "hold",
    "makeCollection",
    "renameCollection",
    "keepCollection",
    "removeCollection",
    "file",
  ],
  /** A share with nothing in it the app could read, one the API refused, one that was lost. */
  share: ["empty", "refused", "lost"],
  /** What the system tells of the app the next time it is opened. */
  crash: ["app"],
  hang: ["app"],
} as const satisfies Record<string, readonly string[]>;
export type AppFaultKind = keyof typeof APP_FAULTS;

/** A version of the app as it names itself: `1.0`, and the number of its build. */
export const AppVersionNumber = z.string().regex(/^\d{1,4}(\.\d{1,4}){0,2}$/);
export const AppBuild = z.string().regex(/^\d{1,9}$/);

export const AppFault = z.object({
  kind: z.enum(Object.keys(APP_FAULTS) as [AppFaultKind, ...AppFaultKind[]]),
  place: z.string().regex(/^([A-Z]{3,6} )?[A-Za-z/{}.-]{1,80}$/),
  /** Of a crash or a hang: the app's own code it was in, by its offset in the file; else empty. */
  frame: z.string().regex(/^(InkAndWit(Share)?\+0x[0-9a-f]{1,8})?$/),
  version: AppVersionNumber,
  build: AppBuild,
});
export type AppFault = z.infer<typeof AppFault>;

/** The most faults one phone sends in a day, and at once. */
export const APP_FAULTS_A_DAY = 20;
/** Body of `POST /app-faults`. */
export const AppFaults = z.object({ faults: z.array(AppFault).min(1).max(APP_FAULTS_A_DAY) });
export type AppFaults = z.infer<typeof AppFaults>;
