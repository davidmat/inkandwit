/** The demo API's answers for this browser: its notifications, its errors and the tools it gives an assistant (WebMCP). */

import type { DeviceApi } from "../../src/api/device.ts";
import * as F from "../fixtures.ts";
import { data, fail, ok } from "../state.ts";

export const deviceDemo: DeviceApi = {
  webmcpSave: () => fail(),
  webmcpHighlight: () => fail(),
  webmcpNote: () => fail(),
  webmcpComment: () => fail(),
  webmcpPage: () => fail(),
  webmcpBulletin: () => fail(),
  webmcpAsk: () => fail(),
  pushKey: () => ok({ publicKey: "BDemoKeyForTheScreensHarnessOnly", apps: true }),
  pushDevices: () => data({ devices: F.PUSH_DEVICES }, { devices: [] }),
  reportClientError: async () => {},
  addPushDevice: () => fail(),
  removePushDevice: () => fail(),
  testPushDevice: () => ok({ delivered: true, status: 201 }),
};
