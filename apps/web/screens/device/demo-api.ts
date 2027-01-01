/** The demo API's answers for this browser: its notifications, its errors and the tools it gives an assistant (WebMCP). */

import type { AssistantCards, AssistantPage } from "@library/schema";
import type { DeviceApi } from "../../src/api/device.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok } from "../state.ts";

const iso = (at: number) => new Date(at).toISOString();

/** The demo page, as the browser's agent reads it. */
function pageForAgents(): AssistantPage {
  const { PAGE } = F;
  return {
    id: PAGE.id,
    kind: PAGE.kind,
    title: PAGE.title,
    summary: PAGE.summary,
    itemId: PAGE.itemId,
    updatedAt: iso(PAGE.updatedAt),
    status: PAGE.status,
    body: PAGE.body,
    revision: PAGE.revision,
    sources: PAGE.citations.map(({ type, id, itemId, title, quote }) => ({
      type,
      id,
      itemId,
      title,
      url: itemId ? `https://example.com/${itemId}` : null,
      quote,
    })),
    items: [],
    links: [],
    comments: [],
  };
}

/** The demo Bulletin, as the browser's agent reads it. */
const cardsForAgents = (): AssistantCards => ({
  cards: F.CARDS.map((card) => ({
    id: card.id,
    kind: card.kind,
    state: card.state,
    body: card.body,
    refs: card.refs.map(({ type, id, label }) => ({ type, id, label: label ?? null })),
    acquisitionId: card.acquisition?.id ?? null,
    createdAt: iso(card.createdAt),
  })),
  next: null,
});

export const deviceDemo: DeviceApi = {
  webmcpSave: () => fail(),
  webmcpHighlight: () => fail(),
  webmcpNote: () => fail(),
  webmcpComment: () => fail(),
  webmcpPage: () => ok(pageForAgents()),
  webmcpBulletin: () => ok(cardsForAgents()),
  webmcpAsk: () => fail(),
  pushKey: () => ok({ publicKey: "BDemoKeyForTheScreensHarnessOnly", apps: true }),
  pushDevices: () => data({ devices: F.PUSH_DEVICES }, { devices: [] }),
  reportClientError: async () => {},
  addPushDevice: () => fail(),
  removePushDevice: () => fail(),
  testPushDevice: () => ok({ delivered: true, status: 201 }),
};
