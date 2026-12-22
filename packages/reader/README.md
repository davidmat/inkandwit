# @library/reader

The reading view and highlighter. Plain DOM and TypeScript with no framework, so the web app, the Chrome extension and the native apps' web view all use it (`docs/architecture.md`).

- `ReaderView` renders canonical content blocks into an element, turns a selection into a highlight selector, shows highlights and reports clicks on them, and reads and restores the reading position.
- Videos, recordings and embeds in the content are drawn by `src/players.ts`: nothing loads before it is pressed, and starting one pauses every other player of the page, those outside the content included.
- `@library/reader/text` is DOM-free: the text model of content and the anchoring of highlights. The API Worker uses it to re-anchor highlights when content is regenerated.
- `@library/reader/reader.css` holds the reading typography, the code theme and the highlight style, and imports KaTeX's stylesheet.

## The text model

Highlights and reading positions are offsets in one string built from the content blocks (rules in `src/text.ts`). The renderer marks every element that holds content text with `data-o`, its start in that string, so a DOM selection maps to offsets and offsets map back to DOM without measuring anything. Rendered math and line breaks are atoms (`data-l`): they count as their LaTeX source or one character, and a selection edge inside them snaps to their edge.

A highlight is painted as `mark.reader-highlight` elements that together hold its quote. In a code block the break between two lines and the indentation of the next are marks of their own with `reader-highlight-gap`, which the stylesheet leaves unpainted, so the code is marked and not the room before it.

## Anchoring

A highlight stores its quote, 32 characters of context on each side and its position. When content is regenerated, `reanchor` keeps the position if quote and context are still there, else picks the best exact occurrence of the quote by context and nearness, else the best approximate match (up to 25% of the quote's characters different; short quotes also need their context). A highlight that cannot be found keeps its quote with no position, so it is listed and not lost.
