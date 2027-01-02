/** Code and formulas painted as the text is drawn, for a page that carries both libraries. */
import hljs from "highlight.js/lib/common";
import katex from "katex";
import { paintWith } from "./painters";

paintWith({ code: hljs, math: katex });
