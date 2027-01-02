// Stands in for `openai` in the bundle. What a provider's package gives is used at once by the
// Librarian's adapter, which is itself imported only when a run starts (`agent/metering.ts`): so
// this file waits for the package, and nothing the Worker reads at its start may import it.
import { load } from "./load";

const whole = await load("openai");
export default whole.default;
