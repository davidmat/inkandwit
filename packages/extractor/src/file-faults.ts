/** Why a file can never be read: what is wrong with it will be so on every try (decision 1880). */
export type FileFault =
  /** It asks for a password. */
  | "password"
  /** It is not whole, or not what it says it is. */
  | "damaged"
  /** A zip, or something else, that is no EPUB. */
  | "not-a-book"
  /** Its chapters are encrypted (DRM). */
  | "protected"
  /** It unpacks to more than is read. */
  | "too-large";

export class UnreadableFile extends Error {
  constructor(
    readonly fault: FileFault,
    message: string,
  ) {
    super(message);
    this.name = "UnreadableFile";
  }
}
