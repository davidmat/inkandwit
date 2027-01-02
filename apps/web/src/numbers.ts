import { locale } from "@library/i18n";

/** A count as it is written in the app, with the reader's own separators: "1,204". */
export const number = (n: number) => n.toLocaleString(locale());
