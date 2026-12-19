import { createFileRoute } from "@tanstack/react-router";
import { Confirm } from "../Confirm";
import { api } from "../config";

/** The passkey check on the way to the admin portal; `?continue=` is the API's hand-off. */
export const Route = createFileRoute("/confirm")({
  validateSearch: (search: Record<string, unknown>): { continue?: string } =>
    typeof search.continue === "string" ? { continue: search.continue } : {},
  component: () => <Confirm api={api} />,
});
