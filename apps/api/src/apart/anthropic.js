// Stands in for `@anthropic-ai/sdk` in the bundle, as openai.js does for its package.
import { load } from "./load";

const whole = await load("anthropic");
export default whole.default;
