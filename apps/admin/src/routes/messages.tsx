import { AnnouncementInput, isFailed } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { MessagesPage, SureMessagePage } from "../messages";
import { need, page, type RefusedStatus, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

async function messagesPage(
  c: Context<PortalEnv>,
  shown: { error?: string; typed?: Typed } = {},
  status?: RefusedStatus,
) {
  const messages = need(await library(c.env).announcements(c.var.token));
  return page(
    c,
    "Messages",
    "messages",
    <MessagesPage messages={messages} {...shown} />,
    status ? { status } : {},
  );
}

routes.get("/messages", (c) => messagesPage(c));

// A message is read over before it goes to everyone: the first press draws it back, and it travels
// in that page's own form. One that cannot be taken goes on to the service, which says why.
routes.post("/messages", async (c) => {
  const fields = await typedIn(c);
  const typed: Typed = { ...fields, words: (fields.words ?? "").replaceAll("\r\n", "\n") };
  if (typed.step === "change") return messagesPage(c, { typed });
  const input = AnnouncementInput.safeParse(typed);
  if (typed.step !== "send" && input.success) {
    const { members, nextAt } = need(await library(c.env).announcements(c.var.token));
    return nextAt === null
      ? page(
          c,
          "Send this message?",
          "messages",
          <SureMessagePage {...input.data} members={members} />,
        )
      : messagesPage(c, { error: "A message went less than a day ago.", typed }, 409);
  }
  const sent = need(
    await library(c.env).announce(c.var.token, { title: typed.title, words: typed.words }),
  );
  if (isFailed(sent)) return messagesPage(c, { error: sent.error, typed }, statusOf(sent));
  return c.redirect(doneAt("/messages", "message-sent", { at: `message-${sent.id}` }), 303);
});

routes.post("/messages/:id/withdraw", async (c) => {
  const id = c.req.param("id");
  const done = need(await library(c.env).withdrawAnnouncement(c.var.token, id));
  if (isFailed(done)) return messagesPage(c, { error: done.error }, statusOf(done));
  return c.redirect(doneAt("/messages", "message-withdrawn", { at: `message-${id}` }), 303);
});
