/**
 * The stylesheet for both directions of writing (decision 1917). The source says left and right, as
 * it always did; in the build each becomes the start or the end of the line, which is the same thing
 * in every language that runs left to right and its mirror in Arabic and Hebrew.
 *
 * Left as they are: a rule that centres something with `left: 50%` and a transform, the membership
 * card, which is a printed thing, `languages.css`, which speaks of the sides, and the styles of
 * libraries.
 */
type Declaration = {
  type: string;
  prop: string;
  value: string;
  parent?: { nodes?: Declaration[] };
  source?: { input?: { file?: string } };
  cloneAfter(change: { prop: string; value: string }): Declaration;
};

const SIDES: Record<string, string> = {
  left: "inset-inline-start",
  right: "inset-inline-end",
  "margin-left": "margin-inline-start",
  "margin-right": "margin-inline-end",
  "padding-left": "padding-inline-start",
  "padding-right": "padding-inline-end",
  "border-left": "border-inline-start",
  "border-right": "border-inline-end",
  "border-left-width": "border-inline-start-width",
  "border-right-width": "border-inline-end-width",
  "border-left-color": "border-inline-start-color",
  "border-right-color": "border-inline-end-color",
  "border-left-style": "border-inline-start-style",
  "border-right-style": "border-inline-end-style",
};

/** The parts of a value, with what is in brackets kept whole. */
function split(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const char of value.trim()) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (/\s/.test(char) && depth === 0) {
      if (part) parts.push(part);
      part = "";
    } else part += char;
  }
  return part ? [...parts, part] : parts;
}

const LEFT_ALONE = /\/node_modules\/|(?:membership-card|languages)\.css$/;

/** The step for PostCSS, which Vite runs over every stylesheet. */
export const logicalStyles = {
  postcssPlugin: "library-logical-styles",
  Once(root: { walkDecls(each: (declaration: Declaration) => void): void }) {
    const all: Declaration[] = [];
    root.walkDecls((declaration) => void all.push(declaration));
    for (const declaration of all) turn(declaration);
  },
};

function turn(declaration: Declaration) {
  if (LEFT_ALONE.test(declaration.source?.input?.file ?? "")) return;
  const { prop, value } = declaration;
  const side = SIDES[prop];
  if (side) {
    const centred = declaration.parent?.nodes?.some(
      (other) => other.prop === "transform" && /translate(?:X|3d)?\(/.test(other.value),
    );
    if (!(centred && (prop === "left" || prop === "right"))) declaration.prop = side;
    return;
  }
  if (prop === "text-align" || prop === "float") {
    const logical = { left: "start", right: "end" }[value];
    if (logical) declaration.value = prop === "float" ? `inline-${logical}` : logical;
    return;
  }
  const parts = split(value);
  if (parts.length !== 4) return;
  if ((prop === "margin" || prop === "padding") && parts[1] !== parts[3]) {
    declaration.cloneAfter({ prop: `${prop}-inline`, value: `${parts[3]} ${parts[1]}` });
  } else if (prop === "border-radius") {
    const [topLeft, topRight, bottomRight, bottomLeft] = parts as [string, string, string, string];
    if (topLeft === topRight && bottomLeft === bottomRight) return;
    for (const [corner, radius] of [
      ["start-start", topLeft],
      ["start-end", topRight],
      ["end-end", bottomRight],
      ["end-start", bottomLeft],
    ])
      declaration.cloneAfter({ prop: `border-${corner}-radius`, value: radius as string });
  }
}
