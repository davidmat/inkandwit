/**
 * The second step before what cannot be taken back (#762): a box to tick beside the button, whose
 * words say what is lost. The pages run no script, so the browser asks for the tick and the route
 * asks again: a form sent without it changes nothing.
 */
import type { Child, FC } from "hono/jsx";

export const Sure: FC<{ children?: Child }> = ({ children }) => (
  <p class="sure">
    <label>
      <input type="checkbox" name="sure" value="1" required /> <span>{children}</span>
    </label>
  </p>
);

/** Whether the box was ticked. */
export const isSure = (form: Record<string, unknown>) => form.sure === "1";

/** What a form with something typed in it is refused with, when its box was not. */
export const NOT_SURE = "Nothing was changed: tick the box to say that you are sure.";
