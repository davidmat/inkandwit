import { createFileRoute } from "@tanstack/react-router";
import { api } from "../config";
import { Home } from "../Home";

/** Reference, a section of its own (decision 850): repos, tools and pages kept to look things up. */
export const Route = createFileRoute("/reference")({
  component: function Reference() {
    return <Home api={api} view="reference" filter={{}} />;
  },
});
