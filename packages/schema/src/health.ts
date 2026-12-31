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
