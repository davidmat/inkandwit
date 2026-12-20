import type { Me } from "@library/schema";
import { createContext } from "react";

/**
 * The account the shell found, for the page it draws: a member, or null when nobody is signed in.
 * Undefined where no shell is around the page (a test, a page drawn alone), and the page then asks
 * for the account itself. The shell has asked before it draws a page, so a page that needs the
 * account draws at once, without a second question and a second empty moment (#382).
 */
export const Account = createContext<Me | null | undefined>(undefined);
