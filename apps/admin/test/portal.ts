/**
 * The portal's Worker with a stand-in `AdminService`, for the tests of one area: a signed-in
 * admin, and the requests a browser would send. Each test makes its own (`await signedIn()`).
 */
import { env } from "cloudflare:test";
import { sessionCookie } from "../src/auth";
import { app } from "../src/index";
import { Library } from "./library";

const ORIGIN = new URL(env.ADMIN_ORIGIN).origin;

export async function signedIn() {
  const library = new Library();
  const session = await library.signIn(library.ticket("state"), "state");
  if (!session) throw new Error("no session");
  const cookie = `${sessionCookie(env)}=${session.token}`;
  const ask = (path: string, init: RequestInit) =>
    app.request(new URL(path, ORIGIN).href, { redirect: "manual", ...init }, {
      ...env,
      LIBRARY: library,
    } as unknown as Env);
  /** A form as the browser writes it, for one that sends a name more than once. */
  const send = (path: string, body: string) =>
    ask(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie,
        Origin: ORIGIN,
      },
      body,
    });
  return {
    library,
    token: session.token,
    get: (path: string, headers: Record<string, string> = {}) =>
      ask(path, { headers: { Cookie: cookie, ...headers } }),
    post: (path: string, form: Record<string, string> = {}) =>
      send(path, new URLSearchParams(form).toString()),
    send,
  };
}
