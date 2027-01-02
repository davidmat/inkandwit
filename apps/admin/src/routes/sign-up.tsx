import { isFailed } from "@library/schema";
import { Hono } from "hono";
import { library, type PortalEnv } from "../auth";
import { doneAt } from "../done";
import { amount, need, page, statusOf, typedIn } from "../route";
import { SignUpPage } from "../sign-up";

export const routes = new Hono<PortalEnv>();

// Whether anybody can make an account without an invitation (decision 1254).
routes.get("/sign-up", async (c) =>
  page(
    c,
    "Sign-up",
    "sign-up",
    <SignUpPage signUp={need(await library(c.env).signUp(c.var.token))} />,
  ),
);

routes.post("/sign-up", async (c) => {
  const form = await typedIn(c);
  const api = library(c.env);
  const set = need(
    await api.setSignUp(c.var.token, {
      open: form.open === "1",
      ceiling: amount(form.ceiling),
      aDay: amount(form.aDay),
      allowanceEur: amount(form.allowanceEur),
    }),
  );
  if (!isFailed(set)) return c.redirect(doneAt("/sign-up", "sign-up-saved"), 303);
  const signUp = need(await api.signUp(c.var.token));
  return page(
    c,
    "Sign-up",
    "sign-up",
    <SignUpPage signUp={signUp} error={set.error} typed={form} />,
    {
      status: statusOf(set),
    },
  );
});
