/** The calls of the API for this browser: its notifications, its errors and the tools it gives an assistant (WebMCP). */
import { unwrap } from "@library/api-client";
import {
  AssistantCards,
  AssistantPage,
  type ClientError,
  LibrarianAnswer,
  type NewPushDevice,
  PushDevice,
  PushDeviceList,
  PushKey,
  PushTest,
  type WebMcpComment,
  WebMcpCommented,
  type WebMcpHighlight,
  WebMcpHighlighted,
  type WebMcpNote,
  WebMcpNoted,
  type WebMcpSave,
  WebMcpSaved,
} from "@library/schema";
import { type Core, json } from "./core";

export interface DeviceApi {
  /** The key a browser subscribes to pushes with (decision 528); null where pushes are not set up. */
  pushKey(): Promise<PushKey>;
  pushDevices(): Promise<PushDeviceList>;
  /** Says that the web app met an error it did not expect: its class and place, no words. */
  reportClientError(body: ClientError): Promise<void>;
  addPushDevice(body: NewPushDevice): Promise<PushDevice>;
  removePushDevice(id: string): Promise<void>;
  testPushDevice(id: string): Promise<PushTest>;
  webmcpSave(body: WebMcpSave): Promise<WebMcpSaved>;
  webmcpHighlight(itemId: string, body: WebMcpHighlight): Promise<WebMcpHighlighted>;
  webmcpNote(itemId: string, body: WebMcpNote): Promise<WebMcpNoted>;
  webmcpComment(pageId: string, body: WebMcpComment): Promise<WebMcpCommented>;
  /** What the browser's agent is given of a page and of the board; it can stop waiting for both. */
  webmcpPage(pageId: string, signal?: AbortSignal): Promise<AssistantPage>;
  webmcpBulletin(cursor?: string, signal?: AbortSignal): Promise<AssistantCards>;
  webmcpAsk(question: string, signal?: AbortSignal): Promise<LibrarianAnswer>;
}

export const deviceApi = ({ client, id }: Core): DeviceApi => ({
  async pushKey() {
    return PushKey.parse(await unwrap(client.GET("/push/key")));
  },
  async pushDevices() {
    return PushDeviceList.parse(await unwrap(client.GET("/push/devices")));
  },
  async reportClientError(body) {
    await unwrap(client.POST("/client-errors", { body, keepalive: true }));
  },
  async addPushDevice(body) {
    return PushDevice.parse(await unwrap(client.POST("/push/devices", { body: json(body) })));
  },
  async removePushDevice(deviceId) {
    await unwrap(client.DELETE("/push/devices/{id}", id(deviceId)));
  },
  async testPushDevice(deviceId) {
    return PushTest.parse(await unwrap(client.POST("/push/devices/{id}/test", id(deviceId))));
  },
  async webmcpSave(body) {
    return WebMcpSaved.parse(await unwrap(client.POST("/webmcp/items", { body: json(body) })));
  },
  async webmcpHighlight(itemId, body) {
    return WebMcpHighlighted.parse(
      await unwrap(
        client.POST("/webmcp/items/{id}/highlights", { ...id(itemId), body: json(body) }),
      ),
    );
  },
  async webmcpNote(itemId, body) {
    return WebMcpNoted.parse(
      await unwrap(client.POST("/webmcp/items/{id}/notes", { ...id(itemId), body: json(body) })),
    );
  },
  async webmcpComment(pageId, body) {
    return WebMcpCommented.parse(
      await unwrap(client.POST("/webmcp/pages/{id}/comments", { ...id(pageId), body: json(body) })),
    );
  },
  async webmcpPage(pageId, signal) {
    return AssistantPage.parse(
      await unwrap(client.GET("/webmcp/pages/{id}", { ...id(pageId), signal: signal ?? null })),
    );
  },
  async webmcpBulletin(cursor, signal) {
    return AssistantCards.parse(
      await unwrap(
        client.GET("/webmcp/bulletin", {
          params: { query: cursor ? { cursor } : {} },
          signal: signal ?? null,
        }),
      ),
    );
  },
  async webmcpAsk(question, signal) {
    return LibrarianAnswer.parse(
      await unwrap(
        client.POST("/webmcp/ask", { body: json({ question }), signal: signal ?? null }),
      ),
    );
  },
});
