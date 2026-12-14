/** What a failed call throws (#281). */
import { describe, expect, it } from "vitest";
import { ApiError, unwrap } from "../src/index";

describe("unwrap", () => {
  it("throws an ApiError with the API's message, status and issues", async () => {
    const issues = [{ path: ["url"], message: "Invalid URL" }];
    const call = Promise.resolve({
      error: { error: "invalid request", issues },
      response: new Response(null, { status: 400 }),
    });
    const thrown = await unwrap(call).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(ApiError);
    expect(thrown).toMatchObject({
      name: "ApiError",
      status: 400,
      message: "invalid request",
      issues,
    });
  });

  it("names the status when the API sent no message", async () => {
    const call = Promise.resolve({
      error: undefined,
      response: new Response(null, { status: 502 }),
    });
    const thrown = await unwrap(call).catch((error: unknown) => error);
    expect(thrown).toMatchObject({
      status: 502,
      message: "Request failed (502)",
      issues: undefined,
    });
  });

  it("returns the data of a call that worked", async () => {
    const call = Promise.resolve({
      data: { id: "x" },
      response: new Response(null, { status: 200 }),
    });
    expect(await unwrap(call)).toEqual({ id: "x" });
  });
});
