/**
 * What every change of the API and every stage of the pipeline costs the database (#831), as
 * `measure.ts` measures the reads. A change may take away what the next one names, so each is
 * made by a member of its own, whose library holds one of everything and `items` items in bulk.
 */
import { env } from "cloudflare:test";
import { CONTRACT, type Operation } from "@library/schema/contract";
import type { PipelineMessage } from "../../src/pipeline";
import { AT_WORK, PAGES } from "../at-work";
import { QUERIES as ASKED, BODIES } from "../bodies";
import { call, createUser, drainQueue, queued, settleBackground, testEnv } from "../helpers";
import { seed } from "../isolation-seed";
import { MESSAGES } from "../messages";
import { pathFor } from "../owned";
import { counting } from "./counting";
import { fill } from "./fill";
import type { Cost } from "./measure";

export type Each = (name: string, sql: string, rowsRead: number) => void;

/** The changes a member can make to a library, as the door's test makes each at work. */
export const changesOf = (inStore: readonly string[]) =>
  CONTRACT.filter(
    (o) =>
      o.method !== "get" &&
      inStore.includes(`${o.method.toUpperCase()} ${o.path.replace(/\{(\w+)\}/g, ":$1")}`),
  );

async function member(items: number, what: string) {
  const user = await createUser(`Load ${what}`);
  const library = await seed(user);
  await fill(env.DB, user.id, `c${user.id}`, items);
  return { user, library };
}

/** One change, and then the stages it hands to the queue, to their end. */
export async function measureChange(o: Operation, items: number, each?: Each): Promise<Cost[]> {
  const name = `${o.method.toUpperCase()} ${o.path}`;
  const { user, library: seeded } = await member(items, o.id);
  const work = AT_WORK[o.id];
  const library = { ...seeded, ...(await work?.ready?.(user, seeded)) };
  const sent =
    work?.text ?? (work?.body ? work.body(library) : (BODIES[o.id]?.(library).body ?? null));
  const body = typeof sent === "string" || sent instanceof Uint8Array ? sent : JSON.stringify(sent);
  // Once unheard: the first call fills what the Worker keeps in memory (the session).
  await call("/shelves", { cookie: user.cookie });
  let part = name;
  const counted = counting(testEnv.DB, each && ((sql, rows) => each(part, sql, rows)));
  const environment = { ...testEnv, DB: counted.db };
  queued.length = 0;
  let from = performance.now();
  const response = await call(
    `${pathFor(o, library)}${work?.query ?? ASKED[o.id]?.(library) ?? ""}`,
    {
      method: o.method.toUpperCase(),
      cookie: user.cookie,
      ...(work?.headers ? { headers: work.headers } : {}),
      ...(sent !== null ? { body } : {}),
    },
    environment,
  );
  await response.arrayBuffer();
  await settleBackground();
  const costs: Cost[] = [
    { name, status: response.status, ms: performance.now() - from, ...counted.take() },
  ];
  if (queued.length > 0) {
    part = `${name}, its stages`;
    from = performance.now();
    const ended = await drainQueue(PAGES, 1, environment);
    await settleBackground();
    costs.push({
      name: part,
      status: ended.map(({ body, result }) => `${body.stage} ${result}`).join(", "),
      ms: performance.now() - from,
      ...counted.take(),
    });
  }
  await work?.after?.();
  return costs;
}

/** A stage's message for a thing of the member's own, run by itself. */
export async function measureStage(
  stage: PipelineMessage["stage"],
  items: number,
  each?: Each,
): Promise<Cost> {
  const { user, library } = await member(items, stage);
  const name = `stage ${stage}`;
  const counted = counting(testEnv.DB, each && ((sql, rows) => each(name, sql, rows)));
  queued.length = 0;
  queued.push(...MESSAGES[stage](user.id, library));
  const from = performance.now();
  const ended = await drainQueue(PAGES, 1, { ...testEnv, DB: counted.db });
  await settleBackground();
  return {
    name,
    status: ended.map(({ body, result }) => `${body.stage} ${result}`).join(", "),
    ms: performance.now() - from,
    ...counted.take(),
  };
}
