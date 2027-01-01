/** What a form does after it was sent, in Chromium: part 0 of #737 (#740, #741). */
import { describe, expect, it } from "vitest";
import { library, open, PORTAL, usePortal } from "./portal";

usePortal();

describe("a form of the portal in a browser", () => {
  it("comes back to the row that was changed, marked, with what was done in sight (#740)", async () => {
    const [, member] = library.membersList;
    if (!member) throw new Error("the stand-in has a second member");
    for (let i = library.membersList.length; i < 40; i++)
      library.membersList.push({ ...member, id: `more-${i}`, name: `Member ${i}` });
    const page = await open();
    await page.goto(`${PORTAL}/members`);
    await page.getByRole("button", { name: "Pause: Member 30" }).click();
    const notice = page.getByRole("status").filter({ hasText: "The account is paused." });
    await notice.waitFor();
    await page.getByRole("button", { name: "Resume: Member 30" }).waitFor();
    const seen = (await page.evaluate(`(() => {
      const row = document.querySelector("tr:target");
      const notice = document.querySelector('[role="status"].done').getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return {
        row: row.id,
        scrolled: scrollY > 500,
        rowInSight: box.top >= notice.bottom && box.bottom <= innerHeight,
        noticeInSight: notice.top >= 0 && notice.bottom <= innerHeight,
        marked: getComputedStyle(row).outlineStyle,
      };
    })()`)) as Record<string, unknown>;
    expect(seen).toEqual({
      row: "member-more-30",
      scrolled: true,
      rowInSight: true,
      noticeInSight: true,
      marked: "solid",
    });
    // The same address, typed or from a bookmark, did nothing and says nothing.
    await page.goto("about:blank");
    await page.goto(`${PORTAL}/members?done=paused#member-more-30`);
    await page.getByRole("button", { name: "Resume: Member 30" }).waitFor();
    expect(await page.getByText("The account is paused.").count()).toBe(0);
  });

  it("keeps a long answer when it is refused, and when the session ended (#741)", async () => {
    const answer = "What the logs held is gone.\nThe rest goes within 30 days.";
    const page = await open();
    await page.goto(`${PORTAL}/data-requests`);
    const real = library.answerDataRequest.bind(library);
    library.answerDataRequest = async () => ({ error: "Not now.", kind: "taken" });
    const field = page.getByLabel("Your answer, for Grace to read").first();
    await field.fill(answer);
    await page.getByRole("button", { name: "Read it over" }).first().click();
    await page.getByRole("button", { name: "Send it" }).click();
    await page.getByRole("alert").filter({ hasText: "Not now." }).waitFor();
    expect(await field.inputValue()).toBe(answer);

    library.answerDataRequest = real;
    library.sessions.clear();
    await page.getByRole("button", { name: "Read it over" }).first().click();
    await page.getByRole("heading", { level: 1, name: "Your session has ended" }).waitFor();
    expect(await page.getByLabel("Your answer").inputValue()).toBe(answer);
    // Signing in opens beside it, so what was typed is still there to copy.
    const [beside] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByRole("link", { name: "Sign in again, in a new tab" }).click(),
    ]);
    await beside.getByRole("heading", { level: 1, name: "Overview" }).waitFor();
    expect(await page.getByLabel("Your answer").inputValue()).toBe(answer);
  });
});
