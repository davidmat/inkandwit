/**
 * What the Chrome extension's session opens (decision 1480): the routes the extension calls, and
 * nothing else of the library. The session waits in a browser's storage for half a year, so it
 * can do what the extension does and no more. An installed extension is older than the API, so a
 * route is added here and never taken away. Its sign-in and its goodbye (`/extension/sessions`)
 * ask for no session and are not on the list.
 */
export const EXTENSION_ROUTES = [
  "GET /me",
  "GET /changes",
  "POST /items",
  "GET /items/:id/highlights",
  "POST /items/:id/highlights",
  "POST /items/:id/captures",
  "PUT /items/:id/shelf",
  "GET /items/:id/collections",
  "PUT /items/:id/collections",
  "GET /collections",
  "POST /collections",
  "POST /notes",
  "PATCH /notes/:id",
] as const;

const OPEN = EXTENSION_ROUTES.map((route) => new RegExp(`^${route.replace(/:\w+/g, "[^/]+")}/?$`));

/** Whether an extension's session may ask for this. */
export const extensionMay = (method: string, path: string): boolean =>
  // Hono answers a HEAD as the GET it stands for.
  OPEN.some((route) => route.test(`${method === "HEAD" ? "GET" : method} ${path}`));

/** What any other route answers an extension's session with. */
export const NOT_FOR_EXTENSION = "The extension cannot do this. Do it in the web app.";
