/**
 * Converts presentation MathML to LaTeX, for pages that carry no TeX source (MathJax's assistive
 * MathML, MathML written by hand). Covers the elements articles use; anything else falls back to
 * its text.
 */

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/** Characters whose LaTeX command differs from the character itself. */
const SYMBOLS: Record<string, string> = {
  α: "\\alpha",
  β: "\\beta",
  γ: "\\gamma",
  δ: "\\delta",
  ε: "\\epsilon",
  ϵ: "\\epsilon",
  ζ: "\\zeta",
  η: "\\eta",
  θ: "\\theta",
  ι: "\\iota",
  κ: "\\kappa",
  λ: "\\lambda",
  μ: "\\mu",
  ν: "\\nu",
  ξ: "\\xi",
  π: "\\pi",
  ρ: "\\rho",
  σ: "\\sigma",
  τ: "\\tau",
  φ: "\\phi",
  ϕ: "\\phi",
  χ: "\\chi",
  ψ: "\\psi",
  ω: "\\omega",
  Γ: "\\Gamma",
  Δ: "\\Delta",
  Θ: "\\Theta",
  Λ: "\\Lambda",
  Π: "\\Pi",
  Σ: "\\Sigma",
  Φ: "\\Phi",
  Ψ: "\\Psi",
  Ω: "\\Omega",
  "∑": "\\sum",
  "∏": "\\prod",
  "∫": "\\int",
  "∞": "\\infty",
  "≤": "\\le",
  "≥": "\\ge",
  "≠": "\\neq",
  "≈": "\\approx",
  "∼": "\\sim",
  "×": "\\times",
  "⋅": "\\cdot",
  "·": "\\cdot",
  "∈": "\\in",
  "∀": "\\forall",
  "∃": "\\exists",
  "→": "\\to",
  "←": "\\leftarrow",
  "⇒": "\\Rightarrow",
  "∂": "\\partial",
  "∇": "\\nabla",
  "…": "\\dots",
  "⋯": "\\cdots",
  "⊤": "\\top",
  "−": "-",
  "∬": "\\iint",
  "∮": "\\oint",
  "±": "\\pm",
  "∝": "\\propto",
  "⊂": "\\subset",
  "⊆": "\\subseteq",
  "∪": "\\cup",
  "∩": "\\cap",
  "∅": "\\emptyset",
  "∉": "\\notin",
  "∊": "\\in",
  "↦": "\\mapsto",
  "⇔": "\\Leftrightarrow",
  "⟨": "\\langle",
  "⟩": "\\rangle",
  "⋮": "\\vdots",
  "⋱": "\\ddots",
  ℓ: "\\ell",
  ℏ: "\\hbar",
  "′": "'",
  "″": "''",
  "‴": "'''",
  // What LaTeX reads as its own where it stands bare.
  "{": "\\{",
  "}": "\\}",
  "%": "\\%",
  "#": "\\#",
  "&": "\\&",
  _: "\\_",
  $: "\\$",
  "∣": "|",
  "‖": "\\|",
  "⁡": "",
  "⁢": "",
};

/** Operators written as words in LaTeX. */
const FUNCTIONS = new Set([
  "sin",
  "cos",
  "tan",
  "log",
  "ln",
  "exp",
  "lim",
  "max",
  "min",
  "sup",
  "inf",
  "det",
  "tanh",
  "sinh",
  "cosh",
  "arg",
]);

function tag(el: Element): string {
  return el.tagName.toLowerCase().replace(/^m:/, "");
}

function symbols(text: string): string {
  let out = "";
  for (const char of text) {
    const symbol = SYMBOLS[char];
    if (symbol === undefined) out += char;
    else out += /^\\[a-zA-Z]+$/.test(symbol) ? `${symbol} ` : symbol;
  }
  return out.trimEnd();
}

/** A script or argument: braced unless it is one character or one command. */
function group(latex: string): string {
  const trimmed = latex.trim();
  if (/^(?:[a-zA-Z0-9]|\\[a-zA-Z]+|\\[a-zA-Z]+\{[^{}]*\})$/.test(trimmed)) return trimmed;
  return `{${trimmed}}`;
}

/** Whether an element is the brace a formula has over or under it. */
function isBrace(el: Element | undefined): boolean {
  return /^[⏞⏟︷︸]$/.test(el?.textContent?.trim() ?? "");
}

function children(el: Element): Element[] {
  return Array.from(el.children).filter((child) => tag(child) !== "annotation");
}

function convert(node: Node): string {
  if (node.nodeType === TEXT_NODE) return symbols((node.textContent ?? "").trim());
  if (node.nodeType !== ELEMENT_NODE) return "";
  const el = node as Element;
  const name = tag(el);
  const kids = children(el);
  const arg = (i: number) => (kids[i] ? convert(kids[i] as Element) : "");
  switch (name) {
    case "mi": {
      const text = (el.textContent ?? "").trim();
      if (FUNCTIONS.has(text)) return `\\${text}`;
      const variant = el.getAttribute("mathvariant");
      const value = symbols(text);
      if (variant === "bold" || variant === "bold-italic") return `\\mathbf{${value}}`;
      if (text.length > 1 && !/^\\/.test(value)) return `\\mathrm{${value}}`;
      return value;
    }
    case "mn":
      return (el.textContent ?? "").trim();
    case "mo": {
      const text = (el.textContent ?? "").trim();
      if (FUNCTIONS.has(text)) return `\\${text}`;
      return symbols(text);
    }
    case "mtext": {
      const text = (el.textContent ?? "").replace(/\s+/g, " ");
      return text.trim() ? `\\text{${text}}` : " ";
    }
    case "mspace":
      return " ";
    case "msup":
      if (/^'+$/.test(arg(1))) return `${group(arg(0))}${arg(1)}`;
      return `${group(arg(0))}^${group(arg(1))}`;
    case "msub":
      return `${group(arg(0))}_${group(arg(1))}`;
    case "msubsup":
      if (/^'+$/.test(arg(2))) return `${group(arg(0))}_${group(arg(1))}${arg(2)}`;
      return `${group(arg(0))}_${group(arg(1))}^${group(arg(2))}`;
    case "mmultiscripts": {
      // The base, pairs of a lower and an upper script after it, and after a mark those before it.
      const mark = kids.findIndex((kid) => tag(kid) === "mprescripts");
      const pairs = (from: number, to: number) => {
        let out = "";
        for (let i = from; i < to; i += 2) {
          const [low, high] = [arg(i), i + 1 < to ? arg(i + 1) : ""];
          out += `${i > from ? "{}" : ""}${low ? `_${group(low)}` : ""}${high ? `^${group(high)}` : ""}`;
        }
        return out;
      };
      const before = mark < 0 ? "" : pairs(mark + 1, kids.length);
      return `${before ? `{}${before}` : ""}${group(arg(0))}${pairs(1, mark < 0 ? kids.length : mark)}`;
    }
    case "munder":
      if (isBrace(kids[1])) return `\\underbrace{${arg(0)}}`;
      if (isBrace(kids[0]?.children[1]) && /^munder$/.test(tag(kids[0] as Element)))
        return `${arg(0)}_${group(arg(1))}`;
      if (isBrace(kids[1]?.children[0]))
        return `\\underbrace{${arg(0)}}_${group(convert(kids[1]?.children[1] ?? (kids[1] as Element)))}`;
      return `${group(arg(0))}_${group(arg(1))}`;
    case "mover": {
      const accent = (kids[1]?.textContent ?? "").trim();
      if (isBrace(kids[1])) return `\\overbrace{${arg(0)}}`;
      if (isBrace(kids[0]?.children[1]) && tag(kids[0] as Element) === "mover")
        return `${arg(0)}^${group(arg(1))}`;
      if (isBrace(kids[1]?.children[0]))
        return `\\overbrace{${arg(0)}}^${group(convert(kids[1]?.children[1] ?? (kids[1] as Element)))}`;
      if (accent === "^") return `\\hat{${arg(0)}}`;
      if (accent === "¯" || accent === "‾") return `\\bar{${arg(0)}}`;
      if (accent === "→") return `\\vec{${arg(0)}}`;
      if (accent === "~") return `\\tilde{${arg(0)}}`;
      return `${group(arg(0))}^${group(arg(1))}`;
    }
    case "munderover":
      return `${group(arg(0))}_${group(arg(1))}^${group(arg(2))}`;
    case "mfrac":
      // A fraction without a line is a choice, or two conditions under a sum.
      if (Number.parseFloat(el.getAttribute("linethickness") ?? "") === 0)
        return `\\genfrac{}{}{0pt}{}{${arg(0)}}{${arg(1)}}`;
      return `\\frac{${arg(0)}}{${arg(1)}}`;
    case "msqrt":
      return `\\sqrt{${joinTex(kids.map(convert))}}`;
    case "mroot":
      return `\\sqrt[${arg(1)}]{${arg(0)}}`;
    case "mfenced": {
      const open = el.getAttribute("open") ?? "(";
      const close = el.getAttribute("close") ?? ")";
      return `${open}${kids.map(convert).join(el.getAttribute("separators") ?? ",")}${close}`;
    }
    case "mtable":
      return `\\begin{matrix}${kids.map(convert).join(" \\\\ ")}\\end{matrix}`;
    case "mtr":
    case "mlabeledtr":
      return kids.map(convert).join(" & ");
    default:
      // math, mrow, mstyle, mpadded, mphantom, semantics, mtd and anything unknown.
      return kids.length ? joinTex(kids.map(convert)) : symbols((el.textContent ?? "").trim());
  }
}

/** Joins LaTeX pieces, keeping a command apart from a letter that follows it ("\\sin x"). */
function joinTex(parts: string[]): string {
  return parts.reduce(
    (out, part) =>
      /\\[a-zA-Z]+$/.test(out) && /^[a-zA-Z0-9]/.test(part) ? `${out} ${part}` : out + part,
    "",
  );
}

/** LaTeX for a MathML element. */
export function mathmlToLatex(math: Element): string {
  return convert(math).replace(/\s+/g, " ").trim();
}
