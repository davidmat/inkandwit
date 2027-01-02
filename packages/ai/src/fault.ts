/**
 * What went wrong with a model call, told from the answer's status and never from a provider's
 * words (decision 1802).
 */

/** A model, or the gateway in front of it, answered with a fault. */
export class CallFailed extends Error {
  readonly status: number;

  constructor(model: string, status: number, said: string) {
    super(`the model ${model} answered ${status}${said ? `: ${said}` : ""}`);
    this.name = "CallFailed";
    this.status = status;
  }
}

/** The status an error carries, if it is one of a call that was answered. */
export function faultStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Whether the same request may well be answered a moment later. */
export function passing(error: unknown): boolean {
  const status = faultStatus(error);
  return status === 408 || status === 429 || (status !== undefined && status >= 500);
}

/**
 * Whether a model was not reached at all, whatever it was asked: it is away, over its limit, or
 * the gateway may not use it. Nothing was paid, and it says nothing about the request. A request
 * the model will never take (400, 413, 422) is not that.
 */
export function unreached(error: unknown): boolean {
  const status = faultStatus(error);
  return status !== undefined && ![400, 413, 422].includes(status);
}

/**
 * What the `AI` binding's `run` answered, when it was asked for the raw response: the JSON of a
 * model's answer, or a `CallFailed` with its status. Without the raw response the binding throws
 * an error that has the status in its words alone. What is no response is passed on as it is:
 * tests answer with plain objects.
 */
export async function replyOf(model: string, answer: unknown): Promise<unknown> {
  if (!(answer instanceof Response)) return answer;
  if (answer.ok) return answer.json();
  const text = await answer.text().catch(() => "");
  let said = text;
  try {
    const body = JSON.parse(text) as {
      description?: unknown;
      errors?: { message?: unknown }[];
      error?: { message?: unknown };
    };
    const message = body.errors?.[0]?.message ?? body.error?.message ?? body.description;
    if (typeof message === "string") said = message;
  } catch {
    // Not JSON: its own text says it.
  }
  throw new CallFailed(model, answer.status, said.slice(0, 300));
}
