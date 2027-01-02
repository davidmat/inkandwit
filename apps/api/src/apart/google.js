// Stands in for `@google/genai` in the bundle, as openai.js does for its package.
import { load } from "./load";

const whole = await load("google");
export const { GoogleGenAI, FinishReason, FunctionCallingConfigMode, ThinkingLevel } = whole;
