/** Background jobs: a job's earlier runs, on the list and on its own page (#764). */
import { expect, it, vi } from "vitest";
import { signedIn } from "./portal";

it("marks a job's latest runs, and says in words how many failed and how long they took", async () => {
  const { get } = await signedIn();
  const html = await (await get("/jobs")).text();
  expect(html).toContain("Latest runs of Feed checks: 2 of 20 failed, longest 41 s.");
  expect(html.match(/class="mark-failed"/g)).toHaveLength(2);
  expect(html).toContain(
    "Latest runs of Bulletin and Chat: The only run went well, longest 500 ms.",
  );
  expect(html).toContain('<a href="/jobs/periodicals">');
  expect(html).toMatch(/runs next at <time datetime="[^"]+:(00|15|30|45):00\.000Z">/);
});

it("lists one job's runs with how long each took, who asked and what it said", async () => {
  const { library, get } = await signedIn();
  const html = await (await get("/jobs/periodicals")).text();
  expect(html).toContain("<h1>Feed checks</h1>");
  expect(html).toContain('<td class="num" data-label="Took">41 s</td>');
  expect(html).toContain('<td data-label="Asked for">by Owner</td>');
  expect(html).toContain("it did not finish");
  expect(html).toContain('<a href="/jobs/periodicals?before=run-feeds-19">Older</a>');
  const older = await (await get("/jobs/periodicals?before=run-feeds-19")).text();
  // A run that failed in a part had done the rest.
  expect(older).toContain("could not read [address] (done all the same: 4 sources checked)");
  expect(older).toContain('<a href="/jobs/periodicals">Newest</a>');
  expect(library.calls.filter((call) => call[0] === "jobRuns").map((call) => call[1])).toEqual([
    "periodicals",
    "periodicals",
  ]);
});

it("shows a job's failures alone, and nothing for a job there is not", async () => {
  const { get } = await signedIn();
  const html = await (await get("/jobs/periodicals?show=failed")).text();
  expect(html.match(/<span class="chip failed">/g)).toHaveLength(3);
  expect(html).not.toContain('<span class="chip ok">');
  expect(await (await get("/jobs/bulletin?show=failed")).text()).toContain(
    "No failures in the last 14 days.",
  );
  expect((await get("/jobs/no-such-job")).status).toBe(404);
});

it("writes the next turn out, also in the minute before it", async () => {
  const { get } = await signedIn();
  const turn = Math.ceil((Date.now() + 1) / 900_000) * 900_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(turn - 30_000);
  try {
    const at = new Date(turn).toISOString();
    expect(await (await get("/jobs")).text()).toContain(
      `runs next at <time datetime="${at}">${at.slice(0, 16).replace("T", " ")} UTC</time>`,
    );
  } finally {
    clock.mockRestore();
  }
});
