import { createFileRoute } from "@tanstack/react-router";
import { ConfirmEmail } from "../ConfirmEmail";
import { api } from "../config";

/** The link in a confirmation mail: `#token=` puts the address on its account. */
export const Route = createFileRoute("/confirm-email")({
  component: () => <ConfirmEmail api={api} hash={window.location.hash} />,
});
