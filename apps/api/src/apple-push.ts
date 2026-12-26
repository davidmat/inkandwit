/**
 * Pushes to the iPhone app through Apple's service (decision 1116), with Web Crypto and `fetch`:
 * one request for each device, signed with the team's key. Workers speak HTTP/2 to an origin that
 * offers it, which Apple's service asks for; `wrangler dev` may not.
 */
import { fromBase64url, type Notice, PUSH_TIMEOUT_MS, signToken } from "./web-push";

export interface AppleKey {
  privateKey: CryptoKey;
  id: string;
  team: string;
}

/** The key from the `.p8` file as Apple gives it: a PKCS#8 private key as PEM. */
export async function appleKey(file: string, id: string, team: string): Promise<AppleKey> {
  // A secret pasted into one line can hold its line ends as the two characters "\n".
  const body = file.replaceAll("\\n", "\n").replace(/-----[A-Z ]+-----/g, "");
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    fromBase64url(body),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return { privateKey, id: id.trim(), team: team.trim() };
}

const HALF_HOUR = 1800;

/**
 * The token that says who sends. Apple refuses one older than an hour, and a new one more than
 * once in twenty minutes, so every instance of the Worker gives it the time of the half hour.
 */
export function appleToken(key: AppleKey, at = Date.now()): Promise<string> {
  const seconds = Math.floor(at / 1000);
  return signToken(
    key.privateKey,
    { alg: "ES256", kid: key.id },
    { iss: key.team, iat: seconds - (seconds % HALF_HOUR) },
  );
}

/**
 * Sends one push and answers Apple's status: 200 sent, 410 for an app that is gone from the phone.
 * A 400 is never read as gone: Apple says `BadDeviceToken` as well for a token of its other service,
 * so a mistake of ours would delete devices that are there.
 */
export async function sendToApp(
  endpoint: string,
  notice: Notice,
  key: AppleKey,
  app: string,
  fetchImpl: (request: Request) => Promise<Response>,
): Promise<number> {
  const response = await fetchImpl(
    new Request(endpoint, {
      method: "POST",
      headers: {
        Authorization: `bearer ${await appleToken(key)}`,
        "Content-Type": "application/json",
        "apns-topic": app,
        "apns-push-type": "alert",
        // Nothing here is urgent: the phone may show it when it suits its battery.
        "apns-priority": "5",
        "apns-expiration": String(Math.floor(Date.now() / 1000) + 24 * 3600),
        // A newer one takes the place of one nobody looked at.
        "apns-collapse-id": "bulletin",
      },
      body: JSON.stringify({
        aps: {
          alert: { title: notice.title, body: notice.body },
          "thread-id": "bulletin",
          ...(notice.badge === undefined ? {} : { badge: notice.badge }),
        },
        open: new URL(notice.navigate).pathname,
      }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    }),
  );
  if (!response.ok && response.status !== 410) {
    // Apple's own word for it tells a wrong key or topic from a token of the other service. The
    // log takes a word and nothing else.
    const { reason } = (await response.json().catch(() => ({}))) as { reason?: unknown };
    const word =
      typeof reason === "string" && /^[A-Za-z]{1,40}$/.test(reason) ? reason : "no reason";
    console.warn(`Apple refused a push: ${response.status} ${word}`);
  }
  return response.status;
}
