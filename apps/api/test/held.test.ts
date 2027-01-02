/**
 * Every door has a limit (milestone 21, decision 1086): a route anybody can call without signing
 * in, and a route that costs money or work elsewhere, refuses a caller past its minute. Every
 * route of the contract is in one of the lists below, so a new one fails here until it is given a
 * limit or said to need none. What is listed as held is called with its limit used up.
 */
import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import { useLinkWeb } from "../src/link-check";
import { COSTLY, type Limit } from "../src/rate-limits";
import { newId } from "../src/util";
import { BODIES, QUERIES } from "./bodies";
import { call, createUser, passkeyChecked, queued, settleBackground, testEnv } from "./helpers";
import { seed } from "./isolation-seed";
import { pathFor } from "./owned";

/** Doors that need no session, each counted by the caller's address. */
const OPEN: Record<string, Limit> = {
  assistantSignIn: "DOOR_LIMIT",
  extensionSignIn: "DOOR_LIMIT",
  createExtensionSession: "DOOR_LIMIT",
  endExtensionSession: "DOOR_LIMIT",
  appSignIn: "DOOR_LIMIT",
  createAppSession: "DOOR_LIMIT",
  endAppSession: "DOOR_LIMIT",
  benchSignIn: "DOOR_LIMIT",
  adminSignIn: "DOOR_LIMIT",
  signOut: "DOOR_LIMIT",
  requestInvite: "REQUEST_LIMIT",
  registerOptions: "REGISTER_LIMIT",
  registerVerify: "REGISTER_LIMIT",
  inviteLink: "REGISTER_LIMIT",
  recover: "RECOVER_LIMIT",
  signUp: "RECOVER_LIMIT",
  signInOffer: "SIGN_IN_LIMIT",
  googleStart: "SIGN_IN_LIMIT",
  googleCallback: "SIGN_IN_LIMIT",
  confirmEmail: "SIGN_IN_LIMIT",
  signInOptions: "SIGN_IN_LIMIT",
  signInVerify: "SIGN_IN_LIMIT",
  reviewSignIn: "SIGN_IN_LIMIT",
};

/** Doors that need no session and no limit: the answer is made without looking anything up. */
const OPEN_AND_FREE = ["health", "openApi"];

/** Refused by a redirect to a page that says so, not with 429 (tested in `rate-limits.test.ts`). */
const REDIRECTED = ["requestInvite", "googleCallback"];

/** Held inside the route, by a limit asked once the route knows what it is given. */
const HELD_ELSEWHERE: Record<string, Limit> = {
  save: "SAVE_LIMIT",
  upload: "SAVE_LIMIT",
  saveEntry: "SAVE_LIMIT",
  acceptAcquisition: "SAVE_LIMIT",
  webmcpSave: "SAVE_LIMIT",
  checkLinks: "CHECK_LIMIT",
  discoverSources: "CHECK_LIMIT",
  makeSource: "CHECK_LIMIT",
  exportPlan: "EXPORT_LIMIT",
  exportArchive: "EXPORT_LIMIT",
};

/**
 * Reads and changes of the member's own rows, that ask nothing of a model, another site or the
 * mail: what they cost is the database's work, which `load/` holds to its size.
 */
const FREE = new Set(
  `me setup listItems shelves upNext getItem updateItem deleteItem restoreItem emptyDeleted restoreCollection getItemReport
  reportItem endItemReport moveToShelf saveProgress savePlace opened openedPage getContent getFile getAsset
  getLayout getMedia getEnrichment listHighlights getCaptureMedia deleteHighlight deleteNote
  listCollections createCollection getCollection updateCollection deleteCollection addToCollection
  removeFromCollection itemCollections setItemCollections itemLinks highlightLinks updateLink
  relationTypes topics topic encyclopedia pageKinds pages page pageVersion changes sync connectors sources
  exportSources getSource updateSource updateFolder unsubscribe entries markAllRead getEntry markEntryRead
  librarianRuns activity undo bulletin getCard markCardsSeen dismissCard chat acquisitions
  declineAcquisition membership updateMembership leaveMembership accountEmail signInWays
  newPasskeyOptions addPasskey removePasskey removeGoogle extensionConnections disconnectExtension
  assistantConnections disconnectAssistant
  myInvites withdrawInvite announcement putAnnouncementAway dataRequests membershipCard interests correctInterest memories addMemory
  updateMemory deleteMemory pitches getPitch dismissPitch drafts createDraft getDraft updateDraft
  deleteDraft publishDraft unpublishDraft pushKey pushDevices removePushDevice
  webmcpBulletin webmcpPage`
    .split(/\s+/)
    .filter(Boolean),
);

const costly = new Set(COSTLY.map(([method, path]) => `${method} ${path}`));
const nameOf = (op: (typeof CONTRACT)[number]) =>
  `${op.method.toUpperCase()} ${op.path.replace(/\{(\w+)\}/g, ":$1")}`;

/** Uses a key's minute up, with room left in it for the call that follows. */
async function useUp(limit: Limit, key: string) {
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 3_000) await new Promise((resolve) => setTimeout(resolve, left + 100));
  while ((await testEnv[limit].limit({ key })).success);
}

describe("a limit on every door", () => {
  it("has a place in these lists for every route, and one alone", () => {
    const places = CONTRACT.map((op) => ({
      id: op.id,
      in: [
        op.id in OPEN,
        OPEN_AND_FREE.includes(op.id),
        op.id in HELD_ELSEWHERE,
        FREE.has(op.id),
        costly.has(nameOf(op)),
      ].filter(Boolean).length,
    }));
    expect(places.filter((place) => place.in !== 1)).toEqual([]);
    // And nothing is listed that the contract no longer has.
    const ids = new Set(CONTRACT.map((op) => op.id as string));
    const listed = [
      ...Object.keys(OPEN),
      ...OPEN_AND_FREE,
      ...Object.keys(HELD_ELSEWHERE),
      ...FREE,
    ];
    expect(listed.filter((id) => !ids.has(id))).toEqual([]);
    const names = new Set(CONTRACT.map(nameOf));
    expect([...costly].filter((name) => !names.has(name))).toEqual([]);
  });

  it("lists as open exactly the routes that ask for no session", async () => {
    const open = CONTRACT.filter((op) => op.auth === false).map((op) => op.id as string);
    expect(open.sort()).toEqual([...Object.keys(OPEN), ...OPEN_AND_FREE].sort());
    for (const op of CONTRACT.filter((op) => op.auth !== false)) {
      const answer = await call(op.path.replace(/\{\w+\}/g, "x"), { method: op.method });
      expect(answer.status, op.id).toBe(401);
    }
  });

  it("refuses a stranger past the limit at every open door", async () => {
    // A number of its own for each door: doors share a limit, so two that are knocked at from one
    // address find it used up by the other.
    const run = newId().slice(0, 4);
    for (const [door, op] of CONTRACT.entries()) {
      const limit = OPEN[op.id];
      if (!limit || REDIRECTED.includes(op.id)) continue;
      const address = `2001:db8:d:${run}::${door.toString(16)}`;
      const knock = () =>
        call(op.path, {
          method: op.method,
          headers: { "CF-Connecting-IP": address },
          redirect: "manual",
          ...(op.method.toUpperCase() === "GET" ? {} : { body: "{}" }),
        });
      expect((await knock()).status, op.id).not.toBe(429);
      await useUp(limit, address);
      expect((await knock()).status, op.id).toBe(429);
    }
  });

  it("refuses a member past the limit at each door that holds itself, with something to do there", async () => {
    useLinkWeb(async () => new Response("not found", { status: 404 }));
    try {
      const member = await createUser("Knocks inside");
      await passkeyChecked(member.id);
      const library = await seed(member);
      await settleBackground();
      queued.length = 0;
      const saves = () =>
        testEnv.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
          .bind(member.id)
          .first<{ n: number }>();
      const before = await saves();
      for (const [id, limit] of Object.entries(HELD_ELSEWHERE)) {
        const op = CONTRACT.find((one) => one.id === id) as (typeof CONTRACT)[number];
        const sent = BODIES[id]?.(library).body ?? null;
        const pdf = "%PDF-1.4";
        const ask = () =>
          call(
            `${pathFor(op, library)}${id === "upload" ? "?name=a.pdf" : (QUERIES[id]?.(library) ?? "")}`,
            {
              method: op.method.toUpperCase(),
              cookie: member.cookie,
              redirect: "manual",
              ...(id === "upload"
                ? {
                    body: pdf,
                    headers: {
                      "Content-Type": "application/pdf",
                      "Content-Length": String(pdf.length),
                    },
                  }
                : sent === null
                  ? {}
                  : { body: JSON.stringify(sent) }),
            },
          );
        await useUp(limit, member.id);
        // A download is refused by the page with its link, which says so.
        const refused = (answer: Response) =>
          id === "exportArchive"
            ? answer.headers.get("Location")?.endsWith("download=busy") === true
            : answer.status === 429;
        let answer = await ask();
        if (!refused(answer)) {
          // The minute turned: use the new one up and ask again.
          await useUp(limit, member.id);
          answer = await ask();
        }
        expect(refused(answer), `${id}: ${answer.status}`).toBe(true);
        await answer.body?.cancel();
      }
      expect(await saves()).toEqual(before);
      expect(queued).toEqual([]);
    } finally {
      useLinkWeb(null);
    }
  });

  it("makes no transcript again past the limit (#802)", async () => {
    const member = await createUser("Transcribes a lot");
    const at = Date.now();
    await testEnv.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
       VALUES (?, ?, 'video', ?, 'A talk', 'ready', 'reading', ?, ?, ?, ?)`,
    )
      .bind(`talk-${member.id}`, member.id, "https://example.com/talk", at, at, at, at)
      .run();
    const ask = () =>
      call(`/items/talk-${member.id}/transcript`, { method: "POST", cookie: member.cookie });
    queued.length = 0;
    await useUp("WORK_LIMIT", member.id);
    expect((await ask()).status).toBe(429);
    expect(queued).toEqual([]);
  });

  it("refuses a member past the limit at everything that costs", async () => {
    const member = await createUser("Asks a lot");
    await useUp("WORK_LIMIT", member.id);
    for (const [method, path] of COSTLY) {
      const ask = () =>
        call(path.replace(/:\w+/g, "x"), {
          method,
          cookie: member.cookie,
          ...(method === "GET" ? {} : { body: "{}" }),
        });
      let answer = await ask();
      if (answer.status !== 429) {
        // The minute turned: use the new one up and ask again.
        await useUp("WORK_LIMIT", member.id);
        answer = await ask();
      }
      expect(answer.status, `${method} ${path}`).toBe(429);
      expect(answer.headers.get("Retry-After"), path).toBe("60");
    }
    // Reading goes on, and so does another member's asking.
    expect((await call("/items", { cookie: member.cookie })).status).toBe(200);
    const other = await createUser("Asks once");
    expect((await call("/search?q=maps", { cookie: other.cookie })).status).not.toBe(429);
  });
});
