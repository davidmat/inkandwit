/**
 * The files PDF.js asks for by name while it draws a page (#894): its decoders for fax-coded,
 * JBIG2 and JPEG 2000 pictures (most scans), the character maps that Japanese, Chinese and Korean
 * files name, the standard fonts a file may leave out, and its colour profiles. They are served
 * from the app's own origin under `/assets/`, so the service worker keeps each at first use, and
 * under PDF.js's own version, so a new one never reads the files of another.
 */
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

const at = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const { version } = JSON.parse(readFileSync(join(at, "package.json"), "utf8")) as {
  version: string;
};
const FOLDERS = ["wasm", "cmaps", "standard_fonts", "iccs"];

/** Where they are served; `PdfView.ts` names the same. */
export const PDF_FILES = `assets/pdfjs-${version}`;

/** Every file by its path in the app. The script runner is for forms, which the reader has none of. */
export function pdfFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const folder of FOLDERS)
    for (const name of readdirSync(join(at, folder)))
      if (statSync(join(at, folder, name)).isFile() && !name.startsWith("quickjs"))
        files.set(`${PDF_FILES}/${folder}/${name}`, join(at, folder, name));
  return files;
}

export function pdfPlugin(): Plugin {
  return {
    name: "library-pdf-files",
    generateBundle() {
      if (this.environment && this.environment.name !== "client") return;
      for (const [fileName, path] of pdfFiles())
        this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
    },
    configureServer(server) {
      const files = pdfFiles();
      server.middlewares.use((request, response, next) => {
        const path = files.get((request.url ?? "").split("?")[0]?.slice(1) ?? "");
        if (!path) return next();
        response.setHeader(
          "content-type",
          path.endsWith(".js")
            ? "text/javascript"
            : path.endsWith(".wasm")
              ? "application/wasm"
              : "application/octet-stream",
        );
        createReadStream(path).pipe(response);
      });
    },
  };
}
