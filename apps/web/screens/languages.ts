/**
 * Draws some screens in some languages, to look at a translation where it is read:
 * `node screens/languages.ts <out dir> <language,…> <screen name,…> [phone,desktop]`. The language
 * `xx` puts every sentence of the app in ⟦brackets⟧, and the English left outside them is printed.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { SCREENS, type SIZES, startHarness } from "./harness.ts";

const [out = "languages-out", languages = "xx", names = "", sizes = "desktop"] =
  process.argv.slice(2);
mkdirSync(resolve(out), { recursive: true });
const wanted = names.split(",").filter(Boolean);
const harness = await startHarness(Number(process.env.SCREENS_PORT ?? 5198));
const left = new Set<string>();
const jobs = SCREENS.filter((s) => !wanted.length || wanted.includes(s.name)).flatMap((screen) =>
  languages
    .split(",")
    .flatMap((language) =>
      sizes.split(",").map((size) => ({ screen, language, size: size as keyof typeof SIZES })),
    ),
);
async function work() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { screen, language, size } = job;
    try {
      const page = await harness.open(screen, size, "light", "ready", async (page) => {
        await page.addInitScript(
          (code) => localStorage.setItem("library-language", code),
          language,
        );
      });
      await page.screenshot({
        path: join(resolve(out), `${screen.name}--${size}-${language}.png`),
      });
      if (language === "xx")
        for (const text of await page.evaluate(() => {
          const found: string[] = [];
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            // Brackets may be around a whole sentence whose elements hold this text.
            let box: Element | null = node.parentElement;
            let inside = /[⟦⟧]/.test(node.textContent ?? "");
            for (let up = 0; box && up < 3; up++, box = box.parentElement)
              if (
                (box.textContent ?? "").length < 400 &&
                /^[^⟦]*⟦[^⟧]*$|⟦/.test(box.textContent ?? "")
              )
                inside = true;
            if (!inside && /[a-z]{2}/i.test(node.textContent ?? ""))
              found.push((node.textContent ?? "").trim().slice(0, 90));
          }
          return found;
        }))
          if (!left.has(text)) {
            left.add(text);
            console.log(`${screen.name}\t${text}`);
          }
      await page.close();
    } catch (error) {
      console.error(
        `${screen.name} ${language} ${size}: ${(error as Error).message.split("\n")[0]}`,
      );
    }
  }
}
await Promise.all([work(), work(), work(), work()]);
await harness.close();
