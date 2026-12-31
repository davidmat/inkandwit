/**
 * The shared work Worker (docs/member-stores.md, "Work done once"; issue #554): work on public
 * content that is done once for everybody. It has no address: the work is found and kept through
 * `SharedWorkService`, and its own clock takes away what ran out.
 */
import { cleanLogs } from "@library/schema/logs";
import { runOut } from "./store";

export { SharedWorkService } from "./service";

// No line of the log names a page or quotes a text (decision 1271).
cleanLogs();

export default {
  // No route leads here; a Worker still answers something to whoever finds a way.
  fetch: () => new Response("Not found.", { status: 404 }),
  async scheduled(_event: ScheduledController, env: Env) {
    const gone = await runOut(env, Date.now());
    console.log("shared", { gone });
  },
};
