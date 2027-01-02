/**
 * A podcast episode written as a page of its own (decision 852): its title, show, date and notes,
 * with its audio named the way an episode's own page names it (`og:audio`), so the extractor makes
 * it an audio item that plays and is transcribed. Used for an episode found in Apple's directory
 * and for a feed entry that carries its audio as an enclosure.
 */

import { enclosureKind } from "@library/schema/enclosures";
import { escapeHtml } from "./blocks-html";

export interface Episode {
  title: string | null;
  show: string | null;
  author: string | null;
  /** The audio file. */
  audio: string;
  image: string | null;
  /** An ISO date or time. */
  published: string | null;
  /** The show notes, as plain text. */
  notes: string | null;
  /** The show notes with their links and lists, in place of the plain text. */
  notesHtml?: string | null;
  /** The address of a finished transcript with its times (WebVTT or SRT), when the feed names one. */
  transcript?: string | null;
}

/** The page; `url` is the address the item was saved from. */
export function episodeHtml(episode: Episode, url: string): string {
  const title = episode.title?.trim() || "Episode";
  const meta = (property: string, content: string | null | undefined) =>
    content ? `<meta property="${property}" content="${escapeHtml(content)}">` : "";
  const date = episode.published ? escapeHtml(episode.published) : null;
  const notes = (episode.notes ?? "")
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return [
    "<!doctype html>",
    `<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    meta("og:title", title),
    meta("og:site_name", episode.show),
    meta("og:audio", episode.audio),
    meta("og:image", episode.image),
    meta("article:published_time", episode.published),
    episode.author ? `<meta name="author" content="${escapeHtml(episode.author)}">` : "",
    "</head><body><article>",
    `<h1>${escapeHtml(title)}</h1>`,
    episode.show
      ? `<p>An episode of ${escapeHtml(episode.show)}${date ? `, <time datetime="${date}">${date.slice(0, 10)}</time>` : ""}.</p>`
      : "",
    ...(episode.notesHtml ? [episode.notesHtml] : notes.map((l) => `<p>${escapeHtml(l)}</p>`)),
    // The transcribe stage reads the transcript a page names before it asks a model.
    `<audio controls src="${escapeHtml(episode.audio)}">${episode.transcript ? `<track kind="captions" src="${escapeHtml(episode.transcript)}">` : ""}</audio>`,
    "</article></body></html>",
  ].join("\n");
}

/** Whether an enclosure is an episode's audio: by its type, or by its file's name. */
export const isAudioEnclosure = (enclosure: { url: string; type: string | null }) =>
  enclosureKind(enclosure) === "audio";
