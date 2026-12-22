/**
 * Zod compiles its checks with `new Function` where it may, and finds out by trying. Workers never
 * allow it and the web app's content policy refuses it (decision 1085), so it is told not to try.
 * Imported before any schema is made.
 */
import { config } from "zod";

config({ jitless: true });
