import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ChatText } from "./ChatText";

afterEach(cleanup);

it("lays out a Chat answer's light Markdown as elements, never as HTML", () => {
  const { container } = render(
    <ChatText
      text={
        "You saved **one** item.\n\n**What it covers**\n- **Definition:** small `services`\n- *Teams* own them\n\n1. First\n2. Second\n\n<img src=x onerror=alert(1)>"
      }
    />,
  );
  expect(container.querySelector("p strong")?.textContent).toBe("one");
  expect([...container.querySelectorAll("ul > li")].map((li) => li.textContent)).toEqual([
    "Definition: small services",
    "Teams own them",
  ]);
  expect(container.querySelector("ul li code")?.textContent).toBe("services");
  expect(container.querySelector("ul li em")?.textContent).toBe("Teams");
  expect(container.querySelectorAll("ol > li")).toHaveLength(2);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(container.textContent).not.toContain("**");
});

it("keeps underscores inside words, and still reads _emphasis_ (PR 106 review)", () => {
  const { container } = render(<ChatText text="Open my_file_name.ts, then read _this_ part." />);
  expect(container.textContent).toBe("Open my_file_name.ts, then read this part.");
  expect([...container.querySelectorAll("em")].map((em) => em.textContent)).toEqual(["this"]);
});

const drawn = (text: string, places = false) =>
  render(<ChatText text={text} places={places} />).container;
const links = (root: HTMLElement) =>
  [...root.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);

it("makes links of addresses, which open in a new tab and say nothing of where from (#924)", () => {
  const root = drawn(
    "See [the **spec**](https://a.example/spec_(v2)) and https://b.example/x_y_z, (or http://c.example/a(b)).\n\n**More: https://d.example/**",
  );
  expect(links(root)).toEqual([
    ["the **spec**", "https://a.example/spec_(v2)"],
    ["https://b.example/x_y_z", "https://b.example/x_y_z"],
    ["http://c.example/a(b)", "http://c.example/a(b)"],
    ["https://d.example/", "https://d.example/"],
  ]);
  for (const a of root.querySelectorAll("a")) {
    expect(a.target).toBe("_blank");
    expect(a.rel).toBe("noreferrer noopener");
  }
  expect(root.textContent).toContain("x_y_z, (or http://c.example/a(b)).");
});

it("leaves every other kind of link the text it is", () => {
  for (const text of [
    "[press](javascript:alert(1))",
    "[press](data:text/html,x)",
    "[press](/activity)",
    "[press](//evil.example)",
    "[press](https://bank.example@evil.example/)",
    "https://bank.example@evil.example/",
    // Words that are one site's address over a link to another.
    "[https://bank.example](https://evil.example)",
    "[www.bank.example](https://evil.example)",
  ]) {
    const root = drawn(text);
    expect(links(root), text).toEqual([]);
    expect(root.textContent).toBe(text);
    cleanup();
  }
  expect(links(drawn("[https://a.example](https://a.example/page)"))).toHaveLength(1);
});

it("draws fenced code as it was written, closed or still being written", () => {
  const root = drawn("Run:\n```sh\na **b**\n\n  https://a.example\n```\nThen:\n\n```\nhalf");
  expect([...root.querySelectorAll("pre")].map((pre) => pre.textContent)).toEqual([
    "a **b**\n\n  https://a.example",
    "half",
  ]);
  expect(root.querySelectorAll("a, strong")).toHaveLength(0);
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Run:", "Then:"]);
});

it("draws a simple table, and leaves a line with a bar in it alone", () => {
  const root = drawn(
    "Five of them:\n| Name | **Where** |\n|---|:--:|\n| A \\| B | [one](https://a.example) |\n| C |\nAfter.\n\na | b",
  );
  expect([...root.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Name", "Where"]);
  expect([...root.querySelectorAll("td")].map((td) => td.textContent)).toEqual([
    "A | B",
    "one",
    "C",
    "",
  ]);
  expect(root.querySelectorAll("table")).toHaveLength(1);
  expect([...root.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
    "Five of them:",
    "After.",
    "a | b",
  ]);
});

it("goes on counting a list with a blank line between its items", () => {
  const root = drawn("1. One\n\n2. Two");
  expect([...root.querySelectorAll("ol")].map((ol) => ol.start)).toEqual([1, 2]);
});

it("leads to Activity where the Librarian sends the reader there (#925)", () => {
  expect(links(drawn("Archived. You can undo it from Activity.", true))).toEqual([
    ["Activity", "/activity"],
  ]);
  cleanup();
  for (const text of [
    "Activity rose in Activity Monitor.",
    "Physical activity",
    "from Activity-based",
  ])
    expect(links(drawn(text, true)), text).toEqual([]);
  // A stranger's words lead nowhere in the app.
  expect(links(drawn("You can undo it from Activity."))).toEqual([]);
});
