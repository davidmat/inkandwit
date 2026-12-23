# Notes

Documentation in VitePress where every example is a diagram drawn as inline SVG beside its Mermaid source. By decision 192 only the source is in `expected.md`: 108 code blocks in the language `mermaid`, whose lines and indentation have to survive an editor's markup ("Try editing the code"). The drawings beside them leave nothing, because the reader draws the source (decision 1060). Eight more examples show a diagram and no source: `media.json` lists the five that are figures. Of the other three, two were not drawn yet when the page was saved, and one is a picture from another site with a label under it, 144 pixels wide, of which only the label would be left.

Examples hold what Markdown and HTML would read as markup (`<br>`, backticks, `**bold**`, entities), and Mermaid writes a label over several lines.
