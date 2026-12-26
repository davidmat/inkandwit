/** The body of an Encyclopedia page, drawn with a number after each sentence for its source. */
import { formatTime, type PagePart, pageLines, pagePassage } from "@library/reader";
import type { PageCitation } from "@library/schema";

/** What the page's text is drawn from. */
export interface PageBody {
  body: string;
  citations: PageCitation[];
}

const NAME = { image: "Image", pdf_region: "PDF region", video_moment: "Video moment" };

/** An element with words or elements in it, never with markup from the text. */
function make<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  ...inside: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  element.append(...inside);
  return element;
}

/** `onCite` is given the source whose number is pressed, as `highlight:<id>`. */
export function drawPage(
  { body, citations }: PageBody,
  onCite: (source: string) => void,
): HTMLElement[] {
  const sources = new Map(citations.map((source) => [`${source.type}:${source.id}`, source]));
  const numbers = new Map<string, number>();
  const cite = (key: string) => {
    const number = numbers.get(key) ?? numbers.size + 1;
    numbers.set(key, number);
    const button = make("button", `${number}`);
    button.type = "button";
    button.setAttribute("aria-label", `Source ${number}`);
    button.addEventListener("click", () => onCite(key));
    // What the library no longer holds is a number that leads nowhere.
    button.disabled = !sources.has(key);
    const mark = make("sup", button);
    mark.className = "cite";
    return mark;
  };
  const inline = (parts: PagePart[]) =>
    parts.map((part) => (typeof part === "string" ? part : cite(part.cite)));

  return pageLines(body).flatMap((line) => {
    if (line.type === "heading") return make("h2", line.text);
    if (line.type === "paragraph") return make("p", ...inline(line.parts));
    if (line.type === "list")
      return make("ul", ...line.items.map((item) => make("li", ...inline(item))));
    const source = sources.get(`highlight:${line.highlight}`);
    const capture = source?.capture;
    if (!capture) return [];
    const said = capture.description || source.quote || NAME[capture.kind];
    const figure = make("figure");
    if (capture.hasMedia) {
      const picture = make("img");
      picture.src = `/highlights/${encodeURIComponent(line.highlight)}/media`;
      picture.alt = said;
      // One that cannot be loaded, without a connection, leaves its words.
      picture.addEventListener("error", () => picture.remove());
      figure.append(picture);
    }
    const at = capture.kind === "video_moment" && capture.at !== null ? capture.at : null;
    figure.append(
      make(
        "figcaption",
        said,
        at === null ? "" : ` (at ${formatTime(at)})`,
        cite(`highlight:${line.highlight}`),
      ),
    );
    return figure;
  });
}

/** The passage that is selected in `text`, without the numbers in it; null when none is. */
export function selectedPassage(text: HTMLElement, body: string) {
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(text)) return null;
  // Only what is of the text: a selection can begin in the title above it.
  const inside = document.createRange();
  inside.selectNodeContents(text);
  if (range.compareBoundaryPoints(Range.START_TO_START, inside) > 0)
    inside.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, inside) < 0)
    inside.setEnd(range.endContainer, range.endOffset);
  const words = inside.cloneContents();
  for (const other of words.querySelectorAll(".cite, figure")) other.remove();
  // Two paragraphs are not one word.
  for (const line of words.querySelectorAll("p, li, h2")) line.append(" ");
  return pagePassage(body, words.textContent ?? "");
}
