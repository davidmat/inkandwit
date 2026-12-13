import { createFileRoute } from "@tanstack/react-router";
import { api } from "../config";
import { Home } from "../Home";
import { viewFrom } from "../Library";

/**
 * Add, as an address: the app's "Add" shortcut (epic #131, part 1). The shell opens the Add
 * dialog over the Reading shelf, and closing it ends on the Library.
 */
export const Route = createFileRoute("/share")({
  component: () => <Home api={api} view={viewFrom("")} />,
});
