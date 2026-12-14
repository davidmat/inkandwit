import { z } from "zod";

/**
 * A record of at most `entries` keys of at most `keyLength` characters: a client's map (connector
 * settings, a WebAuthn response) never grows without limit (#252).
 */
export function boundedRecord<V extends z.ZodType>(value: V, entries = 50, keyLength = 100) {
  return z
    .record(z.string().max(keyLength), value)
    .refine((record) => Object.keys(record).length <= entries, {
      message: `at most ${entries} entries`,
    });
}
