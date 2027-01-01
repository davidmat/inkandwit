/**
 * The WebMCP module on the real API client, for the WebMCP test in Chromium: registers the tools
 * and says whether the browser has the API.
 */
import { createApi } from "../src/api";
import { itemTools, libraryTools, modelContextOf, registerTools } from "../src/webmcp";

const api = createApi("https://api.library.test");
registerTools(libraryTools(api));
// As the shell does for an item that is open (`useWebMcp`).
const item = location.pathname.match(/^\/items\/(.+)/)?.[1];
if (item) registerTools(itemTools(api, item));
document.body.dataset.webmcp = modelContextOf() ? "on" : "off";
