/**
 * The two libraries a text may need to look as it was written: highlight.js colours its code and
 * KaTeX sets its formulas (#896). Together they weigh ten times the reader itself, and most texts
 * hold neither, so this file only names what they do. A page that has room gives them at once
 * (`painted.ts`: the iPhone app, the tests); the web app loads each when a text asks for it
 * (`lazy.ts`), and until then code is plain and a formula is its source, as they are for good
 * where a library could not be loaded.
 */

/** The part of highlight.js the reader uses. */
export interface CodePainter {
  getLanguage(name: string): unknown;
  highlight(text: string, options: { language: string; ignoreIllegals: true }): { value: string };
}

/** The part of KaTeX the reader uses. */
export interface MathPainter {
  render(
    latex: string,
    element: HTMLElement,
    options: {
      displayMode: boolean;
      throwOnError: false;
      output: "htmlAndMathml";
      maxSize: number;
      maxExpand: number;
    },
  ): void;
}

interface Painters {
  code: CodePainter;
  math: MathPainter;
}
type Kind = keyof Painters;

const ready: Partial<Painters> = {};
let loaders: { [K in Kind]?: () => Promise<Painters[K]> } = {};
const loading: { [K in Kind]?: Promise<void> } = {};

/** Gives the painters themselves: every text is painted as it is drawn. */
export function paintWith(painters: Painters): void {
  Object.assign(ready, painters);
}

/** Says how each is loaded, for when a text first holds code or a formula. */
export function paintOnceLoaded(load: { [K in Kind]: () => Promise<Painters[K]> }): void {
  loaders = load;
}

function load(kind: Kind): Promise<void> {
  const loader = loaders[kind];
  if (!loader) return Promise.reject(new Error(`Nothing paints ${kind} here`));
  loading[kind] ??= loader().then((painter) => {
    Object.assign(ready, { [kind]: painter });
  });
  // One that did not load (the device is offline) is asked for again with the next text.
  loading[kind]?.catch(() => {
    delete loading[kind];
  });
  return loading[kind] as Promise<void>;
}

/** Colours code of a language the highlighter knows; anything else stays the plain text it is. */
export function paintCode(code: HTMLElement, text: string, language: string | null): void {
  code.textContent = text;
  if (!language) return;
  const painter = ready.code;
  if (!painter) {
    // A diagram is drawn from its source (diagrams.ts), which no highlighter knows.
    if (language !== "mermaid") code.dataset.waits = "code";
    return;
  }
  delete code.dataset.waits;
  if (!painter.getLanguage(language)) return;
  code.innerHTML = painter.highlight(text, { language, ignoreIllegals: true }).value;
}

export function paintMath(element: HTMLElement, latex: string, displayMode: boolean): void {
  const painter = ready.math;
  if (!painter) {
    element.textContent = latex;
    element.dataset.waits = displayMode ? "math-block" : "math";
    return;
  }
  delete element.dataset.waits;
  try {
    // `maxSize` caps what `\rule` and sizing commands may draw, in em (#252).
    painter.render(latex, element, {
      displayMode,
      throwOnError: false,
      output: "htmlAndMathml",
      maxSize: 20,
      maxExpand: 500,
    });
  } catch {
    element.textContent = latex;
  }
}

/**
 * Loads what the text in `root` waits for, and paints it. `repaint` is given the painting to do,
 * since what stands inside the code (the marks of a highlight) is drawn anew with it. Returns what
 * stops it.
 */
export function paintWaiting(root: HTMLElement, repaint: (paint: () => void) => void): () => void {
  let stopped = false;
  const waiting = (kind: Kind) =>
    Array.from(root.querySelectorAll<HTMLElement>(`[data-waits^="${kind}"]`));
  for (const kind of ["code", "math"] as const) {
    if (!waiting(kind).length || !loaders[kind]) continue;
    load(kind).then(
      () => {
        if (stopped) return;
        repaint(() => {
          for (const element of waiting(kind))
            if (kind === "code")
              paintCode(element, element.textContent ?? "", element.dataset.language ?? null);
            else paintMath(element, element.title, element.dataset.waits === "math-block");
        });
      },
      () => {},
    );
  }
  return () => {
    stopped = true;
  };
}
