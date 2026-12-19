import { createFileRoute } from "@tanstack/react-router";
import { api } from "../config";
import { Recover } from "../Recover";

/** "Lost your passkey?": asks for a link that adds a new passkey to the account. */
export const Route = createFileRoute("/recover")({
  component: () => <Recover api={api} />,
});
