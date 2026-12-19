/**
 * Two quick taps on Accept save a suggestion once (issue #88): the accept claims the Acquisition
 * before it saves, only the claim's holder records the outcome, and a decline waits for it.
 */
import { env } from "cloudflare:test";
import { Acquisition, AcquisitionAccepted, SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { Acquisitions } from "../src/bulletin";
import { LibrarianActions } from "../src/librarian";
import { StageSkipped } from "../src/media";
import { ARTICLE, call, createUser, drainQueue, noFetch } from "./helpers";

async function propose(userId: string, url: string): Promise<string> {
  const proposed = await new LibrarianActions(env.DB, userId).proposeAcquisition({
    url,
    title: "Pressed twice",
    reason: "Test.",
    origin: "web_search",
  });
  const row = await env.DB.prepare("SELECT id FROM acquisitions WHERE user_id = ? AND url = ?")
    .bind(userId, url)
    .first<{ id: string }>();
  if (!row) throw new Error(JSON.stringify(proposed));
  return row.id;
}

const itemsAt = async (userId: string, url: string) =>
  (
    await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND url = ?")
      .bind(userId, url)
      .first<{ n: number }>()
  )?.n;

describe("accepting an Acquisition", () => {
  it("answers with the item when the page was saved in the meantime, and tries a failed one again (#340)", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://twice.example/kept-since";
    const id = await propose(userId, url);
    // Saved by the owner after the suggestion was made, under another spelling of the address.
    const kept = SaveResponse.parse(
      await (
        await call("/items", {
          method: "POST",
          cookie,
          body: JSON.stringify({ url: "https://www.twice.example/kept-since/?utm_source=x" }),
        })
      ).json(),
    );
    await drainQueue({
      ...noFetch,
      fetchPage: async () => {
        throw new StageSkipped("the site did not answer");
      },
    });
    const accepted = await call(`/acquisitions/${id}/accept`, { method: "POST", cookie });
    expect(accepted.ok).toBe(true);
    expect(AcquisitionAccepted.parse(await accepted.json()).itemId).toBe(kept.id);
    const items = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
      .bind(userId)
      .first<{ n: number }>();
    expect(items?.n).toBe(1);
    await drainQueue({ ...noFetch, fetchPage: async () => ARTICLE });
    expect(await (await call(`/items/${kept.id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("refuses an accept while another holds the claim, and saves nothing", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://twice.example/held";
    const id = await propose(userId, url);
    const claim = await new Acquisitions(env.DB, userId).claim(id);
    expect(claim).not.toBeNull();
    const second = await call(`/acquisitions/${id}/accept`, { method: "POST", cookie });
    expect(second.status).toBe(409);
    expect(await itemsAt(userId, url)).toBe(0);
    // A decline waits for the claim too.
    expect((await call(`/acquisitions/${id}/decline`, { method: "POST", cookie })).status).toBe(
      409,
    );
  });

  it("saves it once when Accept is pressed twice", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://twice.example/once";
    const id = await propose(userId, url);
    const [a, b] = await Promise.all([
      call(`/acquisitions/${id}/accept`, { method: "POST", cookie }),
      call(`/acquisitions/${id}/accept`, { method: "POST", cookie }),
    ]);
    // The second tap meets the claim (409) or, if it ran after, the accepted row (200, same item).
    const [first, second] = [a.status, b.status].sort((x, y) =>
      x === 201 ? -1 : y === 201 ? 1 : 0,
    );
    expect(first).toBe(201);
    expect([200, 409]).toContain(second);
    expect(await itemsAt(userId, url)).toBe(1);
  });

  it("records only the claim's holder; a stale claim can be taken over", async () => {
    const { id: userId } = await createUser();
    const id = await propose(userId, "https://twice.example/claim");
    const acquisitions = new Acquisitions(env.DB, userId);
    const at = Date.now();
    const first = await acquisitions.claim(id, at);
    expect(first).toBe(at);
    expect(await acquisitions.claim(id, at + 1_000)).toBeNull();
    const second = await acquisitions.claim(id, at + 61_000);
    expect(second).toBe(at + 61_000);
    // The first, slow request finishes after losing its claim: it records nothing.
    const written = () =>
      env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM events WHERE target_id = ?1) AS events,
                (SELECT COUNT(*) FROM changes WHERE entity = 'acquisition' AND entity_id = ?1) AS changes`,
      )
        .bind(id)
        .first<{ events: number; changes: number }>();
    const before = await written();
    expect(await acquisitions.decide(id, "accepted", null, first as number)).toBe("taken");
    // Nothing that goes with a decision was written either: it is one transaction.
    expect(await written()).toEqual(before);
    await acquisitions.release(id, first as number); // leaves the second claim alone
    expect(await acquisitions.claim(id, at + 62_000)).toBeNull();
    const decided = await acquisitions.decide(id, "accepted", null, second as number);
    expect(decided).not.toBe("taken");
    // The claim is not part of the synced Acquisition.
    expect(Object.keys(Acquisition.parse(decided))).not.toContain("claimedAt");
    expect((decided as Acquisition).decidedAt).not.toBeNull();
  });
});
