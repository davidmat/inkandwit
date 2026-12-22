/**
 * The name stays on one line wherever the extension writes it on a page (docs/brand.md): the
 * spaces around its ampersand do not break.
 */
export const unbroken = (text: string) => text.replace(/Ink & Wit/g, "Ink\u00a0&\u00a0Wit");
