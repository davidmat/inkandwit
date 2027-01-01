import type { ClientError } from "@library/schema";
import { ClientError as Contract } from "@library/schema";
import { beforeEach, expect, it } from "vitest";
import { reportError, watchErrors } from "./report";

const sent: ClientError[] = [];
const page = new EventTarget() as unknown as Window;
beforeEach(() => {
  sent.length = 0;
  watchErrors(
    async (error) => void sent.push(error),
    () => "/items/$itemId",
    page,
  );
});

const thrown = (
  message: string,
  file = "https://members.inkandwit.app/assets/index-Ab_1.js",
  at = 7,
) =>
  Object.assign(new TypeError(message), {
    stack: `TypeError: ${message}\n    at x (${file}:1:${at})`,
  });

it("says the class, the route and the line, and none of the words", () => {
  reportError(thrown("My diary at https://ann.example/assets/diary.js:1:1"));
  expect(sent).toEqual([
    { kind: "TypeError", place: "/items/$itemId", frame: "index-Ab_1.js:1:7" },
  ]);
  expect(Contract.parse(sent[0])).toEqual(sent[0]);
});

it("reads the stack of Safari and Firefox", () => {
  const error = Object.assign(new TypeError("no"), {
    stack: "x@https://members.inkandwit.app/assets/chat-9.js:2:30\n@https://a.example/b.js:1:1",
  });
  reportError(error);
  expect(sent[0]?.frame).toBe("chat-9.js:2:30");
});

it("leaves out what is no fault of the app's", () => {
  reportError(thrown("Failed to fetch"));
  // A file of a version that is gone (#949): the screen is loaded anew instead.
  reportError(thrown("Failed to fetch dynamically imported module: https://x.test/assets/a.js"));
  reportError(thrown("Importing a module script failed."));
  reportError(Object.assign(thrown("no"), { name: "ApiError" }));
  reportError(thrown("no", "chrome-extension://abc/content.js"));
  reportError("a string");
  expect(sent).toEqual([]);
});

it("counts a page that broke though its line is not known", () => {
  reportError(new Error("no"), true);
  expect(sent).toEqual([{ kind: "Error", place: "/items/$itemId", frame: "" }]);
});

it("says a thing once, and five things at most", () => {
  for (let at = 1; at < 9; at++) {
    reportError(thrown("no", undefined, at));
    reportError(thrown("no", undefined, at));
  }
  expect(sent).toHaveLength(5);
});

it("hears what nobody caught", () => {
  page.dispatchEvent(Object.assign(new Event("error"), { error: thrown("no", undefined, 1) }));
  page.dispatchEvent(
    Object.assign(new Event("unhandledrejection"), { reason: thrown("no", undefined, 2) }),
  );
  expect(sent).toHaveLength(2);
});
