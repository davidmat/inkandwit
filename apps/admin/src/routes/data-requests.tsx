import { DATA_WORDS_MAX, isFailed, type PortalDataRequest } from "@library/schema";
import type { Context } from "hono";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { DataRequestsPage, SureAnswerPage } from "../data-requests";
import { doneAt } from "../done";
import { need, page, type RefusedStatus, statusOf, type Typed, typedIn } from "../route";

export const routes = new Hono<PortalEnv>();

const asked = async (c: Context<PortalEnv>) => need(await library(c.env).dataRequests(c.var.token));

function requestsPage(
  c: Context<PortalEnv>,
  requests: PortalDataRequest[],
  refused?: { id: string; error?: string; typed: Typed },
  status?: RefusedStatus,
) {
  return page(
    c,
    "Data requests",
    "data-requests",
    <DataRequestsPage requests={requests} at={Date.now()} {...(refused ? { refused } : {})} />,
    status ? { status } : {},
  );
}

// What members asked about their data (decision 966), and the answer to one.
routes.get("/data-requests", async (c) => requestsPage(c, await asked(c)));

// An answer is read over before it is sent (#759): the first press draws it back, and it travels
// in that page's own form, so it is stored nowhere until it is sent.
routes.post("/data-requests/:id/answer", async (c) => {
  const id = c.req.param("id");
  const fields = await typedIn(c);
  // A form sends each new line as two characters, which the field's own limit counts as one.
  const typed: Typed & { answer: string } = {
    ...fields,
    answer: (fields.answer ?? "").replaceAll("\r\n", "\n").trim(),
  };
  if (typed.step === "send") {
    const done = need(await library(c.env).answerDataRequest(c.var.token, id, typed.answer));
    if (!isFailed(done))
      return c.redirect(doneAt("/data-requests", "answered", { at: `request-${id}` }), 303);
    return requestsPage(c, await asked(c), { id, error: done.error, typed }, statusOf(done));
  }
  const requests = await asked(c);
  const request = requests.find((one) => one.id === id && one.answeredAt === null);
  if (!request)
    return requestsPage(
      c,
      requests,
      { id, error: "This request is gone or was answered already.", typed },
      404,
    );
  if (typed.step === "change") return requestsPage(c, requests, { id, typed });
  if (!typed.answer || typed.answer.length > DATA_WORDS_MAX)
    return requestsPage(
      c,
      requests,
      { id, error: `Write an answer of at most ${DATA_WORDS_MAX} characters.`, typed },
      400,
    );
  return page(
    c,
    "Send this answer?",
    "data-requests",
    <SureAnswerPage request={request} answer={typed.answer} />,
  );
});
