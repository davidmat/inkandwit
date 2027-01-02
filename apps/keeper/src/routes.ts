import { CONTRACT } from "@library/schema/contract";

/**
 * The words the Workers' routes are made of: the API's from its contract, and those of the other
 * Workers by hand. `scripts/routes.test.ts` reads the sources and fails when one is not here.
 */
export const ROUTE_WORDS: ReadonlySet<string> = new Set([
  ...CONTRACT.flatMap(({ path }) => path.split("/")).filter((part) => /^[a-z]/.test(part)),
  // The API's, outside its contract.
  ..."all compliance tweets".split(" "),
  // The admin portal's.
  ...(
    "allowance answer app-health app-review approve audit copy delete download embed fair-use feeds integrations iphone-app jobs shared-work " +
    "letters limits members messages models move open outside pause preview reembed remove repair repeat reports " +
    "requests resend reset revoke run signed-out statistics stores try websearch withdraw"
  ).split(" "),
  // The test bench's.
  ..."c compare default new stop w workloads".split(" "),
  // The MCP server's and the keeper's.
  ..."authorize mcp oauth register status token".split(" "),
]);
