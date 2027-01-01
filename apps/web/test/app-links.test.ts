// @vitest-environment node
/** The links of the web app that the iPhone app opens itself (decision 1403). */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_LINKS_PATH, appLinks, PATHS } from "../app-links";
import { headersFile } from "../headers";

describe("the links the iPhone app takes", () => {
  it("are pages of the web app", () => {
    const routes = readdirSync(new URL("../src/routes", import.meta.url)).map((file) =>
      `/${file.replace(/\.tsx$/, "").replaceAll(".", "/")}`.replace(/\$\w+$/, "?*"),
    );
    for (const path of PATHS) expect(routes).toContain(path);
  });

  it("are the ones the app reads", () => {
    const source = readFileSync(
      new URL("../../apple/InkAndWit/Links.swift", import.meta.url),
      "utf8",
    );
    const read = [...source.matchAll(/case \("(\w+)", ([12])\)/g)].map(
      ([, place, parts]) => `/${place}${parts === "2" ? "/?*" : ""}`,
    );
    expect(read.sort()).toEqual([...PATHS].sort());
  });

  it("are told to iOS as JSON, under the app's whole name", () => {
    const said = appLinks("TEAM123456", "app.inkandwit");
    expect(said.applinks.details[0]?.appIDs).toEqual(["TEAM123456.app.inkandwit"]);
    expect(said.activitycontinuation.apps).toEqual(["TEAM123456.app.inkandwit"]);
    expect(headersFile("https://api.example/", "")).toContain(
      `${APP_LINKS_PATH}\n  Content-Type: application/json`,
    );
  });
});
