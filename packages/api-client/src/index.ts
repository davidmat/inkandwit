/**
 * The Library API client (decision 204). Every front end calls the API through it: the web app,
 * the extension, and the Apple apps later. Its types are generated from the OpenAPI document,
 * which is generated from the contract in `packages/schema`; it carries no rules of its own.
 */
import createFetchClient, { type Client, type ClientOptions } from "openapi-fetch";
import type { components, operations, paths } from "./schema.gen";

export type { components, operations, paths };

/** The schemas of the contract by name, as the API sends them: `Schema<"Item">`. */
export type Schema<Name extends keyof components["schemas"]> = components["schemas"][Name];

export type LibraryClient = Client<paths>;

/** A failed call: the status, the API's `error`, and its `issues` when it sent any. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly status: number,
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
  }
}

/**
 * A client for the API at `baseUrl`. The session is an HttpOnly cookie, so every request includes
 * credentials.
 */
export function createClient(
  baseUrl: string,
  options: Omit<ClientOptions, "baseUrl"> = {},
): LibraryClient {
  return createFetchClient<paths>({
    credentials: "include",
    ...options,
    baseUrl: baseUrl.replace(/\/$/, ""),
  });
}

/**
 * The data of a call, or an `ApiError` thrown with the API's message. For calls that answer with
 * no body, the data is undefined.
 */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok) {
    const message =
      error && typeof error === "object" && "error" in error && typeof error.error === "string"
        ? error.error
        : `Request failed (${response.status})`;
    const issues =
      error && typeof error === "object" && "issues" in error ? error.issues : undefined;
    throw new ApiError(response.status, message, issues);
  }
  return data as T;
}
