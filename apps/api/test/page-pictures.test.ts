import { env } from "cloudflare:test";
import { type Block, ItemContent } from "@library/schema";
import { describe, expect, it } from "vitest";
import { keepPictures, takePictures } from "../src/page-pictures";
import { whatIsMissing } from "../src/stored-content";
import { call, createUser } from "./helpers";
import { saveAndProcess, withoutPictures } from "./intelligence";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A picture as a page writes it in; `seed` makes one unlike another. */
function png(seed: number, size = 6000): string {
  const bytes = new Uint8Array(size).fill(seed);
  bytes.set(PNG);
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

const words =
  "<p>The measurements of the spring show a slow and steady rise of the water.</p>".repeat(8);
const notebook = (...pictures: string[]) =>
  `<html><head><title>Water levels</title></head><body><article><h1>Water levels</h1>${pictures
    .map((src, i) => `${words}<figure><img alt="Chart ${i + 1}" src="${src}"></figure>`)
    .join("")}${words}</article></body></html>`;

const images = (blocks: Block[]) => blocks.flatMap((b) => (b.type === "image" ? [b] : []));

describe("pictures written into a page (#1104, decision 1984)", () => {
  it("keeps the charts of a page that carries them, in order, and serves them", async () => {
    const { cookie } = await createUser();
    const drawn = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${"M0 0L9 9".repeat(700)}"/></svg>`)}`;
    const id = await saveAndProcess(
      cookie,
      "https://notes.example/water",
      notebook(png(1), png(2), drawn),
      withoutPictures,
    );
    const content = ItemContent.parse(
      await (await call(`/items/${id}/content`, { cookie })).json(),
    );
    const kept = images(content.blocks);
    expect(kept.map(({ alt }) => alt)).toEqual(["Chart 1", "Chart 2", "Chart 3"]);
    expect(content.missing).toBeUndefined();
    expect(JSON.stringify(content)).not.toMatch(/data:image|page-picture/);
    const [first, , third] = await Promise.all(
      kept.map(({ src }) => call(new URL(src).pathname, { cookie })),
    );
    expect(first?.headers.get("content-type")).toBe("image/png");
    expect((await first?.arrayBuffer())?.byteLength).toBe(6000);
    expect(third?.headers.get("content-type")).toBe("image/svg+xml");
    await third?.body?.cancel();
  });

  it("says how many it could not keep", async () => {
    const { cookie } = await createUser();
    const noPicture = `data:image/png;base64,${btoa("<script>".repeat(1000))}`;
    const id = await saveAndProcess(
      cookie,
      "https://notes.example/broken",
      notebook(png(3), noPicture),
      withoutPictures,
    );
    const content = ItemContent.parse(
      await (await call(`/items/${id}/content`, { cookie })).json(),
    );
    expect(images(content.blocks)).toHaveLength(1);
    expect(content.missing).toBe("One picture of this page could not be kept and was left out.");
    expect(whatIsMissing("article", [], { picturesLeftOut: 3 })).toBe(
      "3 pictures of this page could not be kept and were left out.",
    );
  });

  it("leaves icons, stand-ins and code that shows such a picture as they are", () => {
    const page = `<img src="${png(4, 300)}" data-src="/real.jpg"><pre>&lt;img src="${png(5)}"&gt;</pre>`;
    expect(takePictures(page)).toEqual({ html: page, taken: new Map() });
    const both = takePictures(`<img data-src="/real.jpg" src='${png(6)}'>`);
    expect(both.html).toBe(`<img data-src="/real.jpg" src='https://page-picture.invalid/0'>`);
  });

  it("keeps a picture inside a quote or a list, once however often it is shown", async () => {
    const { html, taken } = takePictures(`<img src="${png(7)}"><img src="${png(7)}">`);
    const [one = "", two = ""] = [...html.matchAll(/https:[^"]+/g)].map(([address]) => address);
    const image = (src: string): Block => ({ type: "image", src, alt: "" });
    const { blocks, leftOut } = await keepPictures(
      env.SNAPSHOTS,
      "someone",
      "a-page",
      [
        { type: "quote", blocks: [image(one)] },
        { type: "list", ordered: false, items: [[image(two)]] },
      ],
      taken,
    );
    expect(leftOut).toBe(0);
    const addresses = [...JSON.stringify(blocks).matchAll(/\/items\/a-page\/assets\/[\w.]+/g)];
    expect(addresses).toHaveLength(2);
    expect(new Set(addresses.map(String)).size).toBe(1);
  });

  it("takes a drawing written out with quotes of the other kind, or escaped ones", async () => {
    const path = "M0 0L9 9".repeat(700);
    const drawing = (q: string) =>
      `data:image/svg+xml;utf8,<svg xmlns=${q}http://www.w3.org/2000/svg${q} width=${q}100%${q}><path d=${q}${path}${q}/></svg>`;
    const { html, taken } = takePictures(
      `<img src="${drawing("'")}"><img src='${drawing('"')}'><img src="${drawing("&quot;")}">`,
    );
    expect(html).not.toContain("data:image");
    expect(taken.size).toBe(3);
    const blocks: Block[] = [...taken.keys()].map((src) => ({ type: "image", src, alt: "" }));
    const { blocks: kept, leftOut } = await keepPictures(env.SNAPSHOTS, "u", "i", blocks, taken);
    expect(leftOut).toBe(0);
    const last = images(kept)[2]?.src.split("/").at(-1);
    const file = await env.SNAPSHOTS.get(`renditions/u/i/assets/${last}`);
    expect(await file?.text()).toContain('width="100%"');
  });
});
