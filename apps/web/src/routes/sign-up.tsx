import { createFileRoute } from "@tanstack/react-router";
import { api } from "../config";
import { SignUp } from "../SignUp";

/** An account without an invitation: asks for a link that makes one (decision 1254). */
export const Route = createFileRoute("/sign-up")({
  component: () => <SignUp api={api} />,
});
