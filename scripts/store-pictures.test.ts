import { generateKeyPairSync, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { API, main, PAGE, putPictures, SIZES, token } from "./store-pictures.ts";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const key = {
  key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  id: "KEY",
  issuer: "issuer",
};

interface Image {
  id: string;
  name: string;
  state: string;
  bytes: string;
}

/** App Store Connect as its documentation describes it, with one app and one version. */
function apple({
  state = "PREPARE_FOR_SUBMISSION",
  languages = 1,
  fails = "",
  refuseAt = 0,
  old = 1,
} = {}) {
  const images: Image[] = [];
  let placements: { id: string; image: string; group: string }[] = [
    ...Array.from({ length: old }, (_, at) => ({
      id: `old-${at}`,
      image: "theirs",
      group: "IPHONE_DYNAMIC_ISLAND_MEDIUM_PROFILE",
    })),
    { id: "other-1", image: "theirs", group: "IPAD_PROFILE" },
    { id: "other-2", image: "theirs", group: "WATCH_PROFILE" },
  ];
  const calls: string[] = [];
  let made = 0;
  let asked = 0;
  const shown = (image: Image) => ({
    id: image.id,
    attributes: {
      referenceName: image.name,
      state: image.state,
      specId: image.state === "PREPARE_FOR_SUBMISSION" ? `spec-${image.name.split(" ")[0]}` : null,
      stateDetails: image.state === "FAILED" ? { errors: ["BAD"] } : null,
      uploadOperations: [
        { method: "PUT", url: `https://up.test/${image.id}`, length: 4, offset: 0 },
        { method: "PUT", url: `https://up.test/${image.id}`, length: 99, offset: 4 },
      ].map((part) => ({ ...part, requestHeaders: [{ name: "X-Part", value: "1" }] })),
    },
  });
  const answer = (data: unknown, status = 200) =>
    status === 204 ? new Response(null, { status }) : Response.json({ data }, { status });
  const fetch = (async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const url = new URL(input);
    const headers = init.headers as Record<string, string>;
    if (url.host === "up.test") {
      expect(headers).toEqual({ "X-Part": "1" });
      const image = images.find(({ id }) => id === url.pathname.slice(1)) as Image;
      image.bytes += Buffer.from(init.body as Uint8Array).toString();
      return new Response("");
    }
    expect(headers.Authorization).toMatch(/^Bearer .+\..+\..+$/);
    const path = url.pathname.replace("/v1/", "");
    calls.push(`${method} ${path}`);
    const body = init.body ? JSON.parse(String(init.body)).data : undefined;
    const last = path.split("/").at(-1) as string;
    if (path === "apps") return answer([{ id: "1", attributes: { bundleId: "app.inkandwit" } }]);
    if (last === "appStoreVersions")
      return answer([
        { id: "v0", attributes: { platform: "IOS", appVersionState: "READY_FOR_DISTRIBUTION" } },
        { id: "v1", attributes: { platform: "IOS", appVersionState: state, versionString: "1.0" } },
      ]);
    if (last === "appStoreVersionLocalizations")
      return answer(Array.from({ length: languages }, (_, at) => ({ id: `w${at}` })));
    if (path === "appAssetLibraryRefData")
      return answer([
        {
          id: "r",
          attributes: {
            placementTypes: [
              {
                placementType: "APP_SCREENSHOT",
                specMappings: [
                  {
                    placementGroupId: "IPHONE_DYNAMIC_ISLAND_MEDIUM_PROFILE",
                    specs: ["spec-medium"],
                  },
                  // The large size fits the medium place too, as Apple's catalogue may have it.
                  {
                    placementGroupId: "IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE",
                    specs: ["spec-large"],
                  },
                  { placementGroupId: "IPHONE_OTHER_PROFILE", specs: ["spec-large"] },
                  { placementGroupId: "IPAD_PROFILE", specs: ["spec-medium", "spec-ipad"] },
                ],
              },
            ],
          },
        },
      ]);
    if (last === "assetLibrary") return answer({ id: "lib", attributes: {} });
    if (last === "images") return answer(images.map(shown));
    if (path === "appAssetLibraryImages") {
      const name = body.attributes.referenceName as string;
      const image = { id: `i${++made}`, name, state: "AWAITING_UPLOAD", bytes: "" };
      images.push(image);
      return answer(shown(image), 201);
    }
    if (path.startsWith("appAssetLibraryImages/")) {
      const image = images.find(({ id }) => id === last) as Image;
      if (method === "PATCH") {
        expect(body.attributes).toEqual({ uploaded: true });
        image.state = "UPLOAD_COMPLETE";
      } else if (image.state === "UPLOAD_COMPLETE") {
        const now = shown(image);
        image.state = image.name.startsWith(fails || "?") ? "FAILED" : "PREPARE_FOR_SUBMISSION";
        return answer(now);
      }
      return answer(shown(image));
    }
    if (last === "placements") {
      const group = url.searchParams.get("filter[placementGroup]");
      return answer(
        placements
          .filter((one) => one.group === group)
          .map(({ id, image }) => ({ id, relationships: { image: { data: { id: image } } } })),
      );
    }
    if (method === "DELETE") {
      placements = placements.filter(({ id }) => id !== last);
      return answer(null, 204);
    }
    if (path === "appAssetLibraryPlacements") {
      const group = body.attributes.placementGroup;
      const there = placements.filter((one) => one.group === group).length;
      if (there >= 10 || ++asked === refuseAt) return new Response("no", { status: 409 });
      const place = {
        id: `p${++made}`,
        image: body.relationships.image.data.id,
        group,
      };
      placements.unshift(place);
      return answer(place, 201);
    }
    if (path === "appAssetLibraryPlacementOrderingRequests") {
      const order = body.relationships.orderedPlacements.data.map(({ id }: { id: string }) => id);
      // Apple orders a whole group: one that is left out has no place.
      expect(order).toHaveLength(
        placements.filter(({ group }) => group === body.attributes.placementGroup).length,
      );
      placements.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      return answer({ id: "o" }, 201);
    }
    return Response.json({ errors: [{ code: "NOT_FOUND" }] }, { status: 404 });
  }) as typeof globalThis.fetch;
  const page = (group: string) =>
    placements
      .filter((one) => one.group === group)
      .map(({ image }) => images.find(({ id }) => id === image)?.name.split(" ")[1] ?? image);
  return { fetch, calls, images, page };
}

const options = (fetch: typeof globalThis.fetch, said: string[] = []) => ({
  fetch,
  sleep: async () => {},
  read: async (path: string) => Buffer.from(`bytes of ${path.split("/").slice(-2).join("/")}`),
  log: (line: string) => said.push(line),
});
const MEDIUM = "IPHONE_DYNAMIC_ISLAND_MEDIUM_PROFILE";
const LARGE = "IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE";

describe("the pictures of the App Store page", () => {
  it("signs with ES256, for minutes", () => {
    const [head, body, signature] = token(key, 1_000_000).split(".") as [string, string, string];
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(read(head)).toEqual({ alg: "ES256", kid: "KEY", typ: "JWT" });
    expect(read(body)).toEqual({ iss: "issuer", iat: 1000, exp: 1300, aud: "appstoreconnect-v1" });
    const given = { key: publicKey, dsaEncoding: "ieee-p1363" as const };
    expect(
      verify("sha256", Buffer.from(`${head}.${body}`), given, Buffer.from(signature, "base64url")),
    ).toBe(true);
  });

  it("has every picture in the repository", () => {
    for (const size of SIZES)
      for (const name of PAGE[size]) {
        const file = new URL(
          `../apps/apple/screenshots/store/${size}/${name}.jpg`,
          import.meta.url,
        );
        expect(existsSync(file), `${size}/${name}`).toBe(true);
      }
  });

  it("puts every size on the page in order, in place of what was there, and submits nothing", async () => {
    const store = apple();
    const said: string[] = [];
    await putPictures(key, options(store.fetch, said));
    expect(store.page(MEDIUM)).toEqual(PAGE.medium);
    expect(store.page(LARGE)).toEqual(PAGE.large);
    expect(store.page("IPAD_PROFILE")).toEqual(PAGE.ipad);
    expect(store.page("WATCH_PROFILE")).toEqual(["theirs"]);
    expect(store.images[0]?.bytes).toBe("bytes of medium/reading.jpg");
    expect(store.calls.findIndex((call) => call.startsWith("DELETE"))).toBeGreaterThan(
      store.calls.lastIndexOf("POST appAssetLibraryImages"),
    );
    expect(store.calls.filter((call) => /submission/i.test(call))).toEqual([]);
    expect(said.at(-1)).toBe("Nothing was submitted.");
  });

  it("keeps to ten of a size while it replaces them", async () => {
    const store = apple({ old: 10 });
    await putPictures(key, options(store.fetch));
    expect(store.page(MEDIUM)).toEqual(PAGE.medium);
  });

  it("takes nothing away when Apple refuses a place, and finishes the next time", async () => {
    const store = apple({ refuseAt: 3 });
    await expect(putPictures(key, options(store.fetch))).rejects.toThrow("409");
    expect(store.calls.filter((call) => call.startsWith("DELETE"))).toEqual([]);
    expect(store.page(MEDIUM)).toContain("theirs");
    await putPictures(key, options(store.fetch));
    expect(store.page(MEDIUM)).toEqual(PAGE.medium);
    expect(store.page(LARGE)).toEqual(PAGE.large);
  });

  it("changes nothing on a page that is right already", async () => {
    const store = apple();
    await putPictures(key, options(store.fetch));
    store.calls.length = 0;
    await putPictures(key, options(store.fetch));
    expect(store.images).toHaveLength(17);
    expect(store.calls.filter((call) => !call.startsWith("GET"))).toEqual([]);
    expect(store.page(MEDIUM)).toEqual(PAGE.medium);
  });

  it("leaves the page as it was when Apple cannot use a picture", async () => {
    const store = apple({ fails: "large card" });
    await expect(putPictures(key, options(store.fetch))).rejects.toThrow("large card");
    expect(store.page(MEDIUM)).toEqual(["theirs"]);
  });

  it("stops when no version can be edited, or the page is in two languages", async () => {
    const sent = apple({ state: "IN_REVIEW" });
    await expect(putPictures(key, options(sent.fetch))).rejects.toThrow("No version");
    const two = apple({ languages: 2 });
    await expect(putPictures(key, options(two.fetch))).rejects.toThrow("exactly one language");
    expect([...sent.calls, ...two.calls].filter((call) => !call.startsWith("GET"))).toEqual([]);
  });

  it("says what Apple answered without an id, and asks for the key", async () => {
    const refuse = (async (url: string) =>
      url.startsWith(`${API}/v1/apps?`)
        ? Response.json({ data: [{ id: "99", attributes: { bundleId: "app.inkandwit" } }] })
        : new Response("no", { status: 403 })) as typeof globalThis.fetch;
    await expect(putPictures(key, options(refuse))).rejects.toThrow(
      "Apple refused GET apps/…/appStoreVersions: 403 no",
    );
    await expect(main({})).rejects.toThrow("Apple's key");
  });
});
