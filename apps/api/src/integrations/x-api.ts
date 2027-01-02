/**
 * X posts, threads and Articles read through the official X API (decision 666), for a save that
 * sent only a link. The extension still sends what the owner sees (decision 116); this is the
 * server's way in, used before a plain fetch, which X answers with an empty shell.
 *
 * Every read is billed per post returned (pay-per-use), so a capture is fetched once and kept in
 * the shared `x_captures` table by post id, for every member (decision 667). The API's answer is
 * turned into the same `XPostData` the extension sends, so the `site-x` extractor reads both.
 */
import {
  renderXCapture,
  type XMedia,
  type XPostAlone,
  type XPostData,
  type XRun,
  xSize,
  xVideoHtml,
} from "@library/extractor/server";
import type { IntegrationFailure } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { registerOf } from "../store/database";
import { failureOfStatus, integrationOn, recordCall } from "./gateway";

const API = "https://api.x.com/2";

const TWEET_FIELDS =
  "created_at,conversation_id,author_id,entities,note_tweet,referenced_tweets,attachments,in_reply_to_user_id,public_metrics";
const EXPANSIONS =
  "author_id,attachments.media_keys,attachments.poll_ids,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys";
const MEDIA_FIELDS = "url,preview_image_url,alt_text,type,variants,duration_ms,width,height";
const USER_FIELDS = "name,username";
const POLL_FIELDS = "options,voting_status";

/** Most posts a thread keeps, and about what its search reads: a cap on one save's cost. */
export const MAX_THREAD_POSTS = 200;

interface UrlEntity {
  start: number;
  end: number;
  url?: string;
  expanded_url?: string;
  display_url?: string;
  unwound_url?: string;
  title?: string;
  media_key?: string;
}

interface Entities {
  urls?: UrlEntity[];
}

export interface ApiPost {
  id: string;
  text: string;
  /** Every version of the post, oldest first: one id for a post never edited. X sends it always. */
  edit_history_tweet_ids?: string[];
  created_at?: string;
  conversation_id?: string;
  author_id?: string;
  in_reply_to_user_id?: string;
  entities?: Entities;
  note_tweet?: { text: string; entities?: Entities };
  referenced_tweets?: { type: "replied_to" | "quoted" | "retweeted"; id: string }[];
  attachments?: { media_keys?: string[]; poll_ids?: string[] };
  public_metrics?: { reply_count?: number };
  article?: {
    title?: string;
    plain_text?: string;
    preview_text?: string;
    cover_media?: MediaRef;
    media_entities?: MediaRef[];
    entities?: Entities;
  };
}

/** How an Article names a picture: a media key, or an object holding one or the media's ID. */
type MediaRef = string | { media_key?: string; media_id?: string | number; id?: string | number };

interface ApiMedia {
  media_key: string;
  type: "photo" | "video" | "animated_gif";
  url?: string;
  preview_image_url?: string;
  alt_text?: string;
  duration_ms?: number;
  width?: number;
  height?: number;
  /** A video's files: MP4s with their bit rate, and an HLS playlist without one. */
  variants?: { bit_rate?: number; content_type?: string; url?: string }[];
}

interface ApiPoll {
  id: string;
  options?: { position?: number; label: string; votes?: number }[];
  voting_status?: string;
}

/** 720p on X: enough for a column of text, and light on a phone (decision 1044). */
export const MAX_VIDEO_BIT_RATE = 2_500_000;

/**
 * What a video's block needs beside its poster: the MP4 with the highest bit rate up to 2.5
 * Mbit/s (the lowest when all are above), its length, and whether it is a GIF. Empty for a
 * picture, and for a video X gives no MP4 of, which keeps its poster alone.
 */
export function videoFile(item: ApiMedia): Pick<XMedia, "file" | "duration" | "loop"> {
  if (item.type === "photo") return {};
  const files = (item.variants ?? [])
    .flatMap(({ content_type, url, bit_rate }) =>
      content_type === "video/mp4" && url ? [{ url, rate: bit_rate ?? 0 }] : [],
    )
    .sort((a, b) => a.rate - b.rate);
  const file = files.filter(({ rate }) => rate <= MAX_VIDEO_BIT_RATE).at(-1) ?? files[0];
  if (!file) return {};
  return {
    file: file.url,
    ...(item.duration_ms ? { duration: item.duration_ms / 1000 } : {}),
    ...(item.type === "animated_gif" ? { loop: true } : {}),
  };
}

/** A picture's or a video's size, where X gives both sides. */
function sizeOf({ width, height }: ApiMedia): Pick<XMedia, "width" | "height"> {
  return width && height ? { width, height } : {};
}

interface ApiUser {
  id: string;
  name: string;
  username: string;
}

export interface ApiAnswer {
  // biome-ignore lint/suspicious/noExplicitAny: compliance answers share the envelope
  data?: ApiPost | ApiPost[] | any;
  includes?: {
    users?: ApiUser[];
    media?: ApiMedia[];
    tweets?: ApiPost[];
    polls?: ApiPoll[];
  };
  errors?: { title?: string; type?: string; detail?: string; resource_id?: string }[];
  meta?: { next_token?: string; result_count?: number };
}

/** X's API answered with an error, or not at all. */
export class XApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Worth trying again later: a rate limit, X being down, or no answer at all. Anything else (the
 * post gone, the token refused, or a bug of ours in reading the answer) is final, and the save
 * falls back to the page, so a retry never pays for a read that cannot succeed.
 */
export function transientXError(error: unknown): boolean {
  return (
    error instanceof XApiError &&
    (error.status === 0 || error.status === 429 || error.status >= 500)
  );
}

/**
 * Told of every request to X's API once its answer is in: how long it took, and its status (0
 * when no answer came). The gateway's record of the service is written from it.
 */
export type XObserver = (ms: number, status: number) => Promise<void>;

/** How long X may take to answer, its whole answer read (decision 1515). */
export const X_TIMEOUT_MS = 30_000;
/** The same for a file of its compliance check, which can name every kept post. */
export const X_FILE_TIMEOUT_MS = 2 * 60_000;

/** X's fetch, with a dropped connection or a timeout reported as an `XApiError` of status 0. */
async function reach(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  observe?: XObserver,
): Promise<Response> {
  const started = Date.now();
  let response: Response;
  try {
    const answer = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(X_TIMEOUT_MS) });
    // Read here, so that an answer that stops halfway is one that did not come.
    response = new Response((await answer.text()) || null, answer);
  } catch (error) {
    await observe?.(Date.now() - started, 0);
    throw new XApiError(`X API could not be reached: ${(error as Error).message}`, 0);
  }
  await observe?.(Date.now() - started, response.status);
  return response;
}

/** A post's id as X's API takes it (`PostId` in its reference): one to nineteen digits. */
const POST_ID = /^\d{1,19}$/;

/**
 * X answered the read and has no such post to show: deleted, from a protected account, or
 * withheld. The page holds nothing either (X answers it with an error), so the save fails with
 * that reason and keeps nothing (#278).
 */
export class XPostUnavailable extends Error {}

/** X's own kinds of error for a post that is not there, or not shown to this key. */
const UNAVAILABLE =
  /resource-not-found|not-authorized-for-resource|Not Found Error|Authorization Error/;

/** Whether X answered that the post `id` is gone, protected or withheld. */
function unavailable(answer: ApiAnswer, id: string): boolean {
  return (answer.errors ?? []).some(
    (error) =>
      error.resource_id === id && UNAVAILABLE.test(`${error.type ?? ""} ${error.title ?? ""}`),
  );
}

/** Another save is still reading this post from X: the stage is retried, and finds its capture. */
export class XReadInProgress extends Error {}

/**
 * The member, or the deployment, has read its posts for the day (decision 1907): the save is
 * tried again through the day that follows, and then reads the thread whole.
 */
export class XDayFull extends Error {}

/**
 * Posts the deployment may read from X in a UTC day, all members together, unless the Worker
 * variable `X_DAILY_POST_LIMIT` says otherwise: about $10 at $0.005 a post (decision 667). Past
 * it, a save waits for the next day; at 0, X is read as a page.
 */
export const DEFAULT_DAILY_POST_LIMIT = 2000;

/** A thin client: one bearer token, and the fetch to send it with (tests answer it). */
export class XApi {
  private total = { posts: 0, requests: 0 };
  /**
   * The posts X returned to this client. X bills a post once in a UTC day however often it is
   * returned (decision 1907), and in a thread each reply brings the post it answers along.
   */
  readonly returned = new Set<string>();

  constructor(
    private readonly token: string,
    // The global fetch called as a method of this object throws "Illegal invocation" in workerd,
    // so the default calls it as a plain function.
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
    readonly dailyPostLimit = DEFAULT_DAILY_POST_LIMIT,
    private readonly observe?: XObserver,
  ) {}

  /** Posts X has returned to this client and its reads so far, each counted once in a read. */
  get postsRead(): number {
    return this.total.posts;
  }

  /** Requests this client has sent to X's API so far, however they were answered. */
  get requests(): number {
    return this.total.requests;
  }

  /**
   * This client for one read, with the posts of that read alone in `returned`: reads made side by
   * side each know their own. What it counts is counted here too.
   */
  forOneRead(): XApi {
    const one = new XApi(this.token, this.fetchImpl, this.dailyPostLimit, this.observe);
    one.total = this.total;
    return one;
  }

  /**
   * The headers for a compliance job's file. X answers the job with addresses on its own API now,
   * which take the same bearer token as the job (a PUT without it was refused with 401, #396); an
   * address anywhere else (a signed storage address, as X once gave) is sent no token.
   */
  fileHeaders(address: string): Record<string, string> {
    try {
      const { protocol, hostname } = new URL(address);
      if (protocol === "https:" && (hostname === "api.x.com" || hostname === "api.twitter.com"))
        return { Authorization: `Bearer ${this.token}` };
    } catch {}
    return {};
  }

  async get(path: string, params: Record<string, string>): Promise<ApiAnswer> {
    const url = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    this.total.requests++;
    const response = await reach(
      this.fetchImpl,
      url.toString(),
      { headers: { Authorization: `Bearer ${this.token}` } },
      this.observe,
    );
    const body = (await response.json().catch(() => null)) as ApiAnswer | null;
    if (!response.ok || !body)
      throw new XApiError(
        `X API ${path} answered ${response.status}${body?.errors?.[0]?.detail ? `: ${body.errors[0].detail}` : ""}`,
        response.status,
      );
    if (path.startsWith("/tweets")) {
      const data = body.data as ApiPost | ApiPost[] | undefined;
      const before = this.returned.size;
      for (const { id } of [
        ...(Array.isArray(data) ? data : data ? [data] : []),
        ...(body.includes?.tweets ?? []),
      ])
        this.returned.add(id);
      this.total.posts += this.returned.size - before;
    }
    return body;
  }

  /**
   * Starts a batch compliance job (decision 668). The only request to X that is not a read: it
   * creates a job that checks the posts the library keeps, and never posts anything.
   */
  async createComplianceJob(): Promise<ApiAnswer> {
    const response = await reach(
      this.fetchImpl,
      `${API}/compliance/jobs`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "tweets" }),
      },
      this.observe,
    );
    const answer = (await response.json().catch(() => null)) as ApiAnswer | null;
    if (!response.ok || !answer)
      throw new XApiError(`X API /compliance/jobs answered ${response.status}`, response.status);
    return answer;
  }

  /** One post with its author, media and quoted post. */
  lookup(id: string): Promise<ApiAnswer> {
    return this.get("/tweets", {
      ids: id,
      "tweet.fields": TWEET_FIELDS,
      expansions: EXPANSIONS,
      "media.fields": MEDIA_FIELDS,
      "user.fields": USER_FIELDS,
      "poll.fields": POLL_FIELDS,
    });
  }

  /**
   * An Article's text, with its cover and pictures unless `withMedia` is false. Asked for on its
   * own, because X drops `article.plain_text` when other fields come with it; the post is not
   * billed twice on the same day.
   */
  article(id: string, withMedia = true): Promise<ApiAnswer> {
    if (!withMedia) return this.get(`/tweets/${id}`, { "tweet.fields": "article" });
    return this.get(`/tweets/${id}`, {
      "tweet.fields": "article",
      expansions: "article.cover_media,article.media_entities",
      "media.fields": MEDIA_FIELDS,
    });
  }

  /**
   * The author's replies to themselves in a conversation, newest first (full-archive search).
   * `to:` keeps out the author's answers to other people, which are not the thread and would use
   * up the cap on a busy conversation; the conversation's first post is looked up apart. `from`
   * and `to` are times (`to` itself left out).
   */
  conversation(
    conversationId: string,
    handle: string,
    { from, to, next }: { from: number; to?: number; next?: string | undefined },
  ): Promise<ApiAnswer> {
    return this.get("/tweets/search/all", {
      query: `conversation_id:${conversationId} from:${handle} to:${handle}`,
      start_time: new Date(from).toISOString(),
      ...(to ? { end_time: new Date(to).toISOString() } : {}),
      max_results: "100",
      "tweet.fields": TWEET_FIELDS,
      expansions: EXPANSIONS,
      "media.fields": MEDIA_FIELDS,
      "user.fields": USER_FIELDS,
      "poll.fields": POLL_FIELDS,
      ...(next ? { next_token: next } : {}),
    });
  }
}

/** When a post was made, from its ID (X's IDs are Snowflakes). */
export function snowflakeTime(id: string): Date {
  return new Date(Number((BigInt(id) >> 22n) + 1288834974657n));
}

function decodeEntities(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

const X_HOST = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i;

/** Runs of a post's text, with its links; the links that stand for media, a quote or an Article are dropped. */
export function textRuns(
  text: string,
  entities: Entities | undefined,
  dropped: (entity: UrlEntity) => boolean,
): XRun[][] {
  return paragraphs(linkRuns(text, entities, dropped));
}

/**
 * The links of a long post. Its `text` is cut short by X, so the offsets of that text's entities
 * mean nothing in the whole one (decision 1902). Where X sends none for the whole text, the same
 * links are found there by their short address.
 */
function noteEntities(note: NonNullable<ApiPost["note_tweet"]>, short: Entities | undefined) {
  if (note.entities?.urls?.length) return note.entities;
  const urls: UrlEntity[] = [];
  for (const entity of short?.urls ?? []) {
    const at = entity.url ? note.text.indexOf(entity.url) : -1;
    if (at < 0 || !entity.url) continue;
    // Offsets count characters, as X's do.
    const start = Array.from(note.text.slice(0, at)).length;
    urls.push({ ...entity, start, end: start + Array.from(entity.url).length });
  }
  return { urls };
}

/** Whether only links that are dropped, and blanks, follow a link in the text. */
function lastInText(
  text: string,
  entity: UrlEntity,
  entities: Entities | undefined,
  dropped: (entity: UrlEntity) => boolean,
): boolean {
  const chars = Array.from(text);
  for (const other of entities?.urls ?? [])
    if (other.start >= entity.end && dropped(other))
      chars.fill(" ", other.start, Math.min(other.end, chars.length));
  return !chars.slice(entity.end).join("").trim();
}

/** A text as runs, its links placed where their offsets say. */
function linkRuns(
  text: string,
  entities: Entities | undefined,
  dropped: (entity: UrlEntity) => boolean,
): XRun[] {
  const chars = Array.from(text);
  // Only links whose place in the text is known: an Article's entities may come in another shape,
  // and a link without numeric offsets used to swallow the rest of the text (#346).
  const urls = (entities?.urls ?? [])
    .filter(
      (u) =>
        Number.isInteger(u.start) &&
        Number.isInteger(u.end) &&
        u.start < u.end &&
        u.end <= chars.length,
    )
    .sort((a, b) => a.start - b.start);
  const runs: XRun[] = [];
  let at = 0;
  for (const entity of urls) {
    if (entity.start < at) continue;
    if (entity.start > at)
      runs.push({ text: decodeEntities(chars.slice(at, entity.start).join("")) });
    if (!dropped(entity)) {
      const href = entity.unwound_url ?? entity.expanded_url ?? entity.url;
      // A link X gave no address for keeps its own words.
      const label = href
        ? (entity.display_url ?? href)
        : decodeEntities(chars.slice(entity.start, entity.end).join(""));
      runs.push(href ? { text: label, href } : { text: label });
    }
    at = entity.end;
  }
  if (at < chars.length) runs.push({ text: decodeEntities(chars.slice(at).join("")) });
  return runs;
}

/** Runs split into lines, one per line of the text, blank lines kept (empty). */
function lines(runs: XRun[]): XRun[][] {
  const out: XRun[][] = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part)
        (out.at(-1) as XRun[]).push(run.href ? { text: part, href: run.href } : { text: part });
    });
  }
  return out.map((line) => trimRuns(line));
}

/** Splits runs into paragraphs at blank lines; single line breaks stay inside a run. */
function paragraphs(runs: XRun[]): XRun[][] {
  const out: XRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split(/\n{2,}/);
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part)
        (out.at(-1) as XRun[]).push(run.href ? { text: part, href: run.href } : { text: part });
    });
  }
  return out.map((p) => trimRuns(p)).filter((p) => p.some((run) => run.text.trim()));
}

function trimRuns(runs: XRun[]): XRun[] {
  // Neighbouring plain runs (around a dropped link) become one.
  const copy: XRun[] = [];
  for (const run of runs) {
    const last = copy.at(-1);
    if (last && !last.href && !run.href) last.text += run.text;
    else copy.push({ ...run });
  }
  const first = copy[0];
  if (first && !first.href) first.text = first.text.replace(/^\s+/, "");
  const last = copy.at(-1);
  if (last && !last.href) last.text = last.text.replace(/\s+$/, "");
  return copy.filter((run) => run.text);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Whether X gave an Article's text: some of it must be left once it is made into paragraphs. */
export function hasArticleText(article: ApiPost["article"]): boolean {
  return Boolean(article?.plain_text && articleHtml(article.plain_text, article.entities));
}

/** A picture or a video in an Article's body; `src` is a video's poster. */
export interface ArticleMedia
  extends Pick<XMedia, "file" | "duration" | "loop" | "width" | "height"> {
  src: string;
  alt: string;
  video: boolean;
}

/** Ends of a line that make it a sentence, not a heading. */
const SENTENCE_END = /[.!,;:…"”'’)\]]$/;

/**
 * An Article's plain text as the cleaned HTML the extractor turns into blocks (#346). X's API gives
 * the text one block to a line, with a blank line where the body holds something that is not text
 * (a picture, a video, an embedded post, a divider). The Article's pictures fill those places in
 * order, and any left over follow the text. A short line that reads like a title and comes before
 * a long paragraph is a heading. The API gives no other structure, so lists stay paragraphs.
 */
export function articleHtml(
  text: string,
  entities: Entities | undefined,
  media: (ArticleMedia | null)[] = [],
): string {
  const html = articleBlocksHtml(lines(linkRuns(text, entities, () => false)), media);
  // Links that do not fit the text never cost the text itself.
  return (
    html ||
    (entities ? articleBlocksHtml(lines(linkRuns(text, undefined, () => false)), media) : "")
  );
}

function articleBlocksHtml(all: XRun[][], media: (ArticleMedia | null)[]): string {
  const plain = (line: XRun[]) => line.map((run) => run.text).join("");
  if (!all.some((line) => plain(line).trim())) return "";
  const pictures = [...media];
  const out: string[] = [];
  all.forEach((line, i) => {
    const words = plain(line);
    if (!words.trim()) {
      const picture = pictures.shift();
      if (picture) out.push(figureHtml(picture));
      return;
    }
    const next = all.slice(i + 1).find((l) => plain(l).trim());
    const heading =
      words.length <= 80 &&
      !SENTENCE_END.test(words) &&
      !/^[a-z(]/.test(words) &&
      !line.some((run) => run.href) &&
      next !== undefined &&
      plain(next).length > 80;
    const tag = heading ? "h2" : "p";
    out.push(`<${tag}>${runsHtml(line)}</${tag}>`);
  });
  out.push(...pictures.filter((p): p is ArticleMedia => p !== null).map(figureHtml));
  return out.join("\n");
}

function runsHtml(runs: XRun[]): string {
  return runs
    .map((run) => {
      const body = escapeHtml(run.text);
      return run.href ? `<a href="${escapeHtml(run.href)}">${body}</a>` : body;
    })
    .join("");
}

function figureHtml(picture: ArticleMedia): string {
  const { file } = picture;
  if (file) return `<figure>${xVideoHtml({ ...picture, file })}</figure>`;
  const caption = picture.video ? "<figcaption>Video</figcaption>" : "";
  const alt = picture.video ? "Video" : picture.alt;
  return `<figure><img src="${escapeHtml(picture.src)}" alt="${escapeHtml(alt)}"${xSize(picture)}>${caption}</figure>`;
}

/** Turns API posts into what the extension sends, with the answer's users, media and quoted posts. */
export class Mapper {
  private users = new Map<string, ApiUser>();
  private media = new Map<string, ApiMedia>();
  private posts = new Map<string, ApiPost>();
  private polls = new Map<string, ApiPoll>();

  add(answer: ApiAnswer): void {
    for (const user of answer.includes?.users ?? []) this.users.set(user.id, user);
    for (const item of answer.includes?.media ?? []) this.media.set(item.media_key, item);
    for (const poll of answer.includes?.polls ?? []) this.polls.set(poll.id, poll);
    // What an answer brings along never takes the place of what a request of its own gave.
    for (const post of answer.includes?.tweets ?? [])
      this.posts.set(post.id, { ...post, ...this.posts.get(post.id) });
    const data = answer.data;
    for (const post of Array.isArray(data) ? data : data ? [data] : []) {
      const known = this.posts.get(post.id);
      this.posts.set(post.id, known ? { ...known, ...post } : post);
    }
  }

  post(id: string): ApiPost | undefined {
    return this.posts.get(id);
  }

  user(id: string | undefined): ApiUser | undefined {
    return id ? this.users.get(id) : undefined;
  }

  /** Whether a post is an X Article (its only link points at one). */
  static isArticle(post: ApiPost): boolean {
    if (post.article) return true;
    return (post.entities?.urls ?? []).some((u) => /\/i\/article\//.test(u.expanded_url ?? ""));
  }

  /** A post as the extension sends it; `alone` is one shown inside another. */
  map(post: ApiPost, alone = false): XPostData {
    const author = this.user(post.author_id);
    const handle = author?.username ?? "i";
    const quotedId = post.referenced_tweets?.find((r) => r.type === "quoted")?.id;
    const quotedPost = quotedId && !alone ? this.posts.get(quotedId) : undefined;
    const mediaKeys = new Set(post.attachments?.media_keys ?? []);
    const standsFor = (entity: UrlEntity) => {
      const href = entity.expanded_url ?? "";
      if (entity.media_key || /\/(photo|video)\/\d+$/.test(href)) return true;
      // The link to a quoted post that is not shown is all there is of it (decision 1902).
      if (quotedPost && href.includes(`/status/${quotedId}`)) return true;
      return /\/i\/article\//.test(href);
    };
    const note = post.note_tweet;
    const whole = note?.text ?? post.text;
    const entities = note ? noteEntities(note, post.entities) : post.entities;
    // A card where X draws one: for a link it has the page's title of, at the end of the text. The
    // link is then shown once, by that title; any other stays in the text, where it was written.
    const link = (entities?.urls ?? []).find(
      (u) =>
        u.title &&
        !standsFor(u) &&
        !X_HOST.test(u.unwound_url ?? u.expanded_url ?? "https://x.com/") &&
        lastInText(whole, u, entities, standsFor),
    );
    const card = link
      ? { url: (link.unwound_url ?? link.expanded_url) as string, title: link.title ?? null }
      : null;
    const text = textRuns(whole, entities, (entity) => entity === link || standsFor(entity));
    const media: XMedia[] = [];
    for (const key of mediaKeys) {
      const item = this.media.get(key);
      if (!item) continue;
      const src = item.type === "photo" ? item.url : item.preview_image_url;
      if (src)
        media.push({
          kind: item.type === "photo" ? "image" : "video",
          src,
          alt: item.alt_text ?? "",
          ...videoFile(item),
          ...sizeOf(item),
          ...(item.type === "photo" ? {} : { asked: 1 as const }),
        });
    }
    const poll = (post.attachments?.poll_ids ?? [])
      .map((id) => this.polls.get(id))
      .find((found) => found?.options?.length);
    const article = hasArticleText(post.article)
      ? {
          title: post.article?.title ?? null,
          cover: this.coverOf(post.article?.cover_media),
          html: articleHtml(
            post.article?.plain_text ?? "",
            post.article?.entities,
            this.articleMedia(post.article?.media_entities, post.article?.cover_media),
          ),
          layout: ARTICLE_LAYOUT,
        }
      : Mapper.isArticle(post)
        ? {
            title:
              post.article?.title ??
              post.entities?.urls?.find((u) => /\/i\/article\//.test(u.expanded_url ?? ""))
                ?.title ??
              null,
            cover: null,
            html: "",
          }
        : null;
    const base = {
      id: post.id,
      url: `https://x.com/${handle}/status/${post.id}`,
      handle,
      name: author?.name ?? null,
      time: post.created_at ?? null,
      text,
      media,
      card,
      article,
      ...(poll
        ? {
            poll: {
              options: [...(poll.options ?? [])]
                .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
                .map(({ label, votes }) => ({ label, votes: votes ?? 0 })),
              open: poll.voting_status === "open",
            },
          }
        : {}),
    };
    return { ...base, quoted: quotedPost ? this.alone(quotedPost) : null };
  }

  /** A post shown inside another: what it quotes itself stays a link. */
  private alone(post: ApiPost): XPostAlone {
    const { quoted: _, ...rest } = this.map(post, true);
    return rest;
  }

  /** The post of somebody else that `post` answers, when X gave it. */
  answeredBy(post: ApiPost): XPostAlone | null {
    const id = post.referenced_tweets?.find((r) => r.type === "replied_to")?.id;
    const answered = id ? this.posts.get(id) : undefined;
    return answered && answered.author_id !== post.author_id ? this.alone(answered) : null;
  }

  private coverOf(ref: MediaRef | undefined): string | null {
    const item = this.mediaFor(ref);
    return item?.url ?? item?.preview_image_url ?? null;
  }

  /** The media an Article names, found among the answer's media by key or by ID. */
  private mediaFor(ref: MediaRef | undefined): ApiMedia | undefined {
    if (!ref) return undefined;
    if (typeof ref === "string")
      return (
        this.media.get(ref) ?? [...this.media.values()].find((m) => m.media_key.endsWith(`_${ref}`))
      );
    if (ref.media_key) return this.media.get(ref.media_key);
    const id = ref.media_id ?? ref.id;
    if (id === undefined) return undefined;
    return [...this.media.values()].find((m) => m.media_key.endsWith(`_${id}`));
  }

  /**
   * An Article's pictures in the order X lists them, its cover left out (it is shown apart). One
   * that cannot be shown (missing from the answer, or a video without a poster) keeps its place as
   * null, so the pictures after it still fill their own gaps in the text.
   */
  private articleMedia(
    refs: MediaRef[] | undefined,
    cover: MediaRef | undefined,
  ): (ArticleMedia | null)[] {
    const coverKey = this.mediaFor(cover)?.media_key;
    const out: (ArticleMedia | null)[] = [];
    for (const ref of refs ?? []) {
      const item = this.mediaFor(ref);
      if (item && item.media_key === coverKey) continue;
      const src = item ? (item.type === "photo" ? item.url : item.preview_image_url) : undefined;
      out.push(
        item && src
          ? {
              src,
              alt: item.alt_text ?? "",
              video: item.type !== "photo",
              ...videoFile(item),
              ...sizeOf(item),
            }
          : null,
      );
    }
    return out;
  }
}

/**
 * The thread a post belongs to: the unbroken chain of replies by its author to their own posts
 * that runs through it (decision 116), oldest first. `posts` are the author's posts in the
 * conversation. `gone` says whether X has no such post any more: what answered one of the author's
 * own posts that was deleted follows the post before it, as it did when the author wrote it
 * (decision 1906).
 */
export function threadOf(
  focal: ApiPost,
  posts: ApiPost[],
  gone: (id: string) => boolean = () => false,
): ApiPost[] {
  const byId = new Map(posts.map((p) => [p.id, p]));
  byId.set(focal.id, focal);
  const inOrder = [...byId.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const parents = new Map<string, string | undefined>();
  for (const p of inOrder) {
    const up = p.referenced_tweets?.find((r) => r.type === "replied_to")?.id;
    const bridged =
      up && !byId.has(up) && p.author_id && p.in_reply_to_user_id === p.author_id && gone(up)
        ? inOrder.findLast((earlier) => BigInt(earlier.id) < BigInt(up))?.id
        : undefined;
    parents.set(p.id, bridged ?? up);
  }
  const parent = (p: ApiPost) => parents.get(p.id);
  // Back to the head: the first post whose parent is not one of the author's.
  let head = focal;
  const seen = new Set<string>([focal.id]);
  for (;;) {
    const up = parent(head);
    const next = up ? byId.get(up) : undefined;
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    head = next;
  }
  // Forward from the head: the earliest reply to the last post, each step.
  const children = new Map<string, ApiPost[]>();
  for (const p of byId.values()) {
    const up = parent(p);
    if (up) children.set(up, [...(children.get(up) ?? []), p]);
  }
  const chain = [head];
  const inChain = new Set([head.id]);
  for (;;) {
    const last = chain.at(-1) as ApiPost;
    const replies = (children.get(last.id) ?? [])
      .filter((p) => !inChain.has(p.id))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    // Stay on the focal post's branch when the author replied to one post more than once.
    const next = replies.find((p) => isAncestor(p, focal, byId, parent)) ?? replies[0];
    if (!next) break;
    chain.push(next);
    inChain.add(next.id);
  }
  return chain;
}

function isAncestor(
  candidate: ApiPost,
  of: ApiPost,
  byId: Map<string, ApiPost>,
  parent: (p: ApiPost) => string | undefined,
): boolean {
  let at: ApiPost | undefined = of;
  const seen = new Set<string>();
  while (at && !seen.has(at.id)) {
    if (at.id === candidate.id) return true;
    seen.add(at.id);
    const up = parent(at);
    at = up ? byId.get(up) : undefined;
  }
  return false;
}

/**
 * The newest version of an edited post, read when it is not in `answer` yet. X's own pages differ
 * on what a lookup by an older version's id gives (that version, or the newest one under its own
 * id), so both are read: every version lists them all, oldest first.
 */
async function newestVersion(
  api: XApi,
  mapper: Mapper,
  answer: ApiAnswer,
  id: string,
): Promise<ApiPost | undefined> {
  const data = Array.isArray(answer.data) ? answer.data : answer.data ? [answer.data] : [];
  const asked = mapper.post(id) ?? data.find((post) => post.edit_history_tweet_ids?.includes(id));
  const newest = asked?.edit_history_tweet_ids?.at(-1);
  if (!newest || newest === asked?.id) return asked;
  if (!mapper.post(newest)) mapper.add(await api.lookup(newest));
  return mapper.post(newest) ?? asked;
}

/** Most windows of time a long thread's start is looked for in. */
const WINDOWS = 12;

/** What a search of an author's replies to themselves found. */
interface Found {
  posts: ApiPost[];
  /** Posts were left unread. */
  cut: boolean;
  /** Read from the first post on, so what was left unread is after what was read. */
  fromStart: boolean;
}

/**
 * The author's own posts in a conversation. The search gives the newest first, a hundred at a
 * time. A longer thread is read on towards its start when the saved post is among those; when
 * it is older, as the thread's first post is, they say nothing of what follows it, so the thread
 * is read from its first post on, in windows of time (decision 1903).
 */
async function ownPosts(
  api: XApi,
  mapper: Mapper,
  focal: ApiPost,
  conversation: string,
  handle: string,
): Promise<Found> {
  const found = new Map<string, ApiPost>();
  const search = async (window: { from: number; to?: number; next?: string | undefined }) => {
    const answer = await api.conversation(conversation, handle, window);
    mapper.add(answer);
    const data = answer.data as ApiPost | ApiPost[] | undefined;
    for (const post of Array.isArray(data) ? data : data ? [data] : []) found.set(post.id, post);
    return answer.meta?.next_token;
  };
  const start = snowflakeTime(conversation).getTime() - 60_000;
  let next = await search({ from: start });
  const times = [...found.keys()].map((id) => snowflakeTime(id).getTime());
  const oldest = Math.min(...times);
  const older = found.size > 0 && snowflakeTime(focal.id).getTime() < oldest;
  if (!next || !older) {
    while (next && found.size < MAX_THREAD_POSTS) next = await search({ from: start, next });
    return { posts: [...found.values()], cut: Boolean(next), fromStart: false };
  }
  // As long as the newest hundred took, to begin with: an author keeps about one pace.
  let width = Math.max(Math.max(...times) - oldest, 60_000);
  const end = oldest + 1_000;
  let from = start;
  for (let asked = 0; asked < WINDOWS && from < end; asked++) {
    // What the windows before this one hold is the thread's start, without a gap.
    const read = [...found.keys()].filter((id) => snowflakeTime(id).getTime() < from).length;
    if (read >= MAX_THREAD_POSTS) break;
    const before = found.size;
    const to = Math.min(from + width, end);
    next = undefined;
    do next = await search({ from, to, next });
    while (next && found.size - before < MAX_THREAD_POSTS);
    // Too many for one window, whose first posts are then not read: a shorter one.
    if (next) width /= 8;
    else {
      from = to;
      if (found.size - before < 25) width *= 4;
    }
  }
  return { posts: [...found.values()], cut: from < end, fromStart: true };
}

/** A thread as it was read. */
export interface ReadThread {
  /** The posts, ready for `renderXCapture`. */
  thread: XPostData[];
  /** Every version of the thread's posts X told of, since an edit gives a post another id. */
  versions: string[];
  /**
   * Fit to be kept for others: the whole thread, or a long one from its first post up to the cap.
   * False when the search failed, when posts before these are missing, or when X gave an Article
   * without its text.
   */
  complete: boolean;
}

/**
 * Reads a post's whole thread through the API. With `newest`, the thread is read at the newest
 * version of the post. A failure that passes (X limiting or down) is thrown whichever request it
 * meets, so that the save is tried again and no part of a thread passes for the whole of it: a
 * post X returned already is not billed again that day (decision 1900).
 */
export async function readThread(
  api: XApi,
  saved: string,
  { newest = false }: { newest?: boolean } = {},
): Promise<ReadThread | null> {
  const mapper = new Mapper();
  const answer = await api.lookup(saved);
  mapper.add(answer);
  const focal = newest ? await newestVersion(api, mapper, answer, saved) : mapper.post(saved);
  if (!focal) {
    // X says the post is not there for anyone, or not for this key: deleted, never made, from a
    // protected account or withheld. Any other answer without it is read as a page (#278).
    if (unavailable(answer, saved)) throw new XPostUnavailable(`X does not show post ${saved}`);
    return null;
  }
  if (focal.note_tweet)
    // X does not document what the links of a long post come in: key names only.
    console.info("X API gave a long post", {
      fields: Object.keys(focal.note_tweet),
      entityKinds: Object.keys(focal.note_tweet.entities ?? {}),
      linkKeys: Object.keys(focal.note_tweet.entities?.urls?.[0] ?? {}),
    });
  const conversation = focal.conversation_id;
  let complete = true;
  let thread = [focal];
  let before = false;
  let after: XPostData["missing"];
  const author = mapper.user(focal.author_id);
  const repliesToOthers =
    focal.in_reply_to_user_id && focal.in_reply_to_user_id !== focal.author_id;
  // A conversation's first post nobody answered has no thread to look for.
  const unanswered = conversation === focal.id && focal.public_metrics?.reply_count === 0;
  if (author && conversation && !repliesToOthers && !unanswered) {
    let found: Found = { posts: [], cut: false, fromStart: false };
    try {
      // The conversation's first post, when it is not the saved one: the head of the thread. Only
      // read here, where a thread can follow: every read is billed.
      if (conversation !== focal.id && !mapper.post(conversation))
        mapper.add(await api.lookup(conversation));
      found = await ownPosts(api, mapper, focal, conversation, author.username);
    } catch (error) {
      if (transientXError(error)) throw error;
      // X will not answer this on another try either: the save keeps the post and says that there
      // may be more, and a later save of its link reads it again.
      console.error("X API refused the thread search; keeping the post alone", error);
      complete = false;
      after = "unknown";
    }
    const own = found.posts;
    const root = mapper.post(conversation);
    if (root && root.author_id === focal.author_id && !own.some((p) => p.id === root.id))
      own.push(root);
    thread = threadOf(
      focal,
      own.map((p) => mapper.post(p.id) ?? p),
      // Only a search that read everything can say that a post is not there.
      (id) => complete && !found.cut && !mapper.post(id),
    );
    if (found.fromStart) {
      const kept = Math.max(MAX_THREAD_POSTS, thread.findIndex((p) => p.id === focal.id) + 1);
      if (found.cut || thread.length > kept) after = "after";
      thread = thread.slice(0, kept);
    }
    const head = thread[0];
    // A head that answers somebody else is a thread's first post; one that answers its author is not.
    const toOthers = head?.in_reply_to_user_id && head.in_reply_to_user_id !== head.author_id;
    before = found.cut && head?.id !== conversation && !toOthers;
    if (before) complete = false;
  }
  // Articles: their text comes from a request of its own.
  for (const post of thread) {
    if (!Mapper.isArticle(post) || hasArticleText(post.article)) continue;
    try {
      try {
        mapper.add(await api.article(post.id));
      } catch (error) {
        // X refusing the pictures' fields must not cost the text: asked again without them.
        if (transientXError(error)) throw error;
        console.warn("X API refused an Article's pictures; reading its text alone", error);
      }
      // Should X leave the text out when the pictures are asked for too, the text comes first.
      if (!hasArticleText(mapper.post(post.id)?.article))
        mapper.add(await api.article(post.id, false));
    } catch (error) {
      if (transientXError(error)) throw error;
      console.error("X API Article read failed; keeping the post without its text", error);
    }
    // X sometimes gives an Article's title without its text (#346): the save keeps what there is,
    // and nothing is kept for others, so a later save reads it again. What X sent is logged,
    // without its content, so the next case shows why.
    const article = mapper.post(post.id)?.article;
    if (!hasArticleText(article)) {
      complete = false;
      console.warn("X API gave an Article without its text", {
        post: post.id,
        fields: Object.keys(article ?? {}),
        textLength: article?.plain_text?.length ?? null,
        // The shape of its links (key names only), in case they are what made the text vanish.
        linkKeys: Object.keys(article?.entities?.urls?.[0] ?? {}),
        entityKinds: Object.keys(article?.entities ?? {}),
      });
    }
  }
  const posts = thread.map((post) => mapper.map(mapper.post(post.id) ?? post));
  const [first, last] = [posts[0], posts.at(-1)];
  const answered = mapper.answeredBy(thread[0] ?? focal);
  if (first && answered) first.answers = answered;
  if (last && after) last.missing = after;
  if (first && before) first.missing = "before";
  return {
    thread: posts,
    versions: thread.flatMap((post) => mapper.post(post.id)?.edit_history_tweet_ids ?? []),
    complete,
  };
}

/** Every post ID a capture holds, quoted and answered posts included, for the compliance check. */
export function captureIds(thread: XPostData[]): string[] {
  const ids = new Set<string>();
  for (const post of thread) {
    ids.add(post.id);
    if (post.quoted?.id) ids.add(post.quoted.id);
    if (post.answers?.id) ids.add(post.answers.id);
  }
  return [...ids];
}

interface CaptureRow {
  thread: string;
}

/**
 * The layout an Article read through the API is kept in: 2 keeps its pictures and headings (#346),
 * 3 its videos' files (decision 1044), 4 the size of its pictures and videos (decision 1631).
 */
export const ARTICLE_LAYOUT = 4;

/**
 * Who a read is made for (milestone 19, criterion 14): a member whose save caused it, or the
 * app's own upkeep (`x-booking.ts`). Every read is booked to one of them, and a capture taken
 * from the shared cache is no read and is booked to nobody.
 */
export interface XReader {
  /**
   * Holds `posts` for a read that is about to be made, so reads at once cannot pass a day's
   * number between them, and gives back how to settle the hold with the posts X bills (none
   * gives it back). "full" when this reader's day is used up, and null when no read may be made
   * for this reader at all for now.
   */
  hold(posts: number): Promise<((read: number) => Promise<void>) | "full" | null>;
}

export interface XCaptureOptions {
  now?: number;
  /** How long a save waits for another save's read of the same post. */
  waitMs?: number;
  reader?: XReader;
  /**
   * The kept capture is to be replaced: it holds a post X reported as edited (`x-edits.ts`) or
   * is in an older layout (`x-refresh.ts`). It is not used, the post is read again at its newest
   * version, and the new copy takes the old one's place, if it is whole.
   */
  again?: boolean;
  /**
   * Posts X reported as deleted (`x-compliance.ts`): a copy that still holds one is not kept, and
   * their ids leave the capture with them.
   */
  without?: ReadonlySet<string>;
}

/**
 * The capture document for an X address, from the shared cache or the API; null when the address
 * is not a post, no token is set, the admin has switched X off, the member's account rests, or X
 * has nothing to give (the caller then fetches the page). Throws `XDayFull` when the member or
 * the deployment has read its posts for the day. A whole copy that is out of date is read again,
 * and is what the save is given when that brings nothing newer, unless X says the post is gone.
 */
export async function xCapture(
  library: D1Database,
  api: XApi | null,
  url: string,
  options: XCaptureOptions = {},
): Promise<string | null> {
  const { now = Date.now(), again = false } = options;
  // A save hands in its member's library, which may be a store of the member's own: the kept
  // posts, the claims and the day's count are beside the register, never in a store.
  const db = registerOf(library);
  const target = xPost(new URL(url));
  // X is not asked for an id no post can have: it would answer that the request is wrong.
  if (!target || !api || !POST_ID.test(target.id)) return null;
  const cached = again ? null : await keptThread(db, target.id, now);
  if (cached) return renderXCapture(cached, url);
  const old = again ? null : (await wholeCopy(db, target.id))?.thread;
  try {
    const read = await readOnce(db, api, target.id, url, options);
    if (read) return read;
  } catch (error) {
    // A post X no longer shows is given to nobody, though its copy waits for the next check.
    if (!old || error instanceof XPostUnavailable) throw error;
    console.warn("X gave no newer copy of a kept post; the kept one is used", error);
  }
  return old ? renderXCapture(old, url) : null;
}

/** Reads a post from X, or takes the copy that another save makes of it meanwhile. */
async function readOnce(
  db: D1Database,
  api: XApi,
  postId: string,
  url: string,
  { now = Date.now(), waitMs = WAIT_MS, reader, again = false, without }: XCaptureOptions,
): Promise<string | null> {
  // Switched off in the portal (decision 844), or by a limit of no posts at all: nothing is read
  // from X, and the caller reads the address as a page. What is already kept is still used.
  if (api.dailyPostLimit <= 0 || !(await integrationOn(db, "x"))) return null;
  // Two saves of the same post close together (two members, or a retried queue message) must not
  // both pay for it: the first claims the post, the second waits for its capture (decision 667).
  // Each claim carries its own token, so a save only ever releases the claim it holds.
  const token = crypto.randomUUID();
  if (!(await claim(db, postId, token))) {
    // A save reading this post now would keep the copy this read is to replace: tried again.
    if (again) throw new XReadInProgress(`A save is reading X post ${postId}`);
    const waited = await waitForCapture(db, postId, token, waitMs, now);
    if (waited) return renderXCapture(waited, url);
  }
  try {
    // Another save may have kept it between the first look and the claim.
    const kept = again ? null : await keptThread(db, postId, now);
    if (kept) return renderXCapture(kept, url);
    // The budget is reserved before reading, at the most a read can cost, so saves of different
    // posts at once cannot overshoot it; what the read really cost is settled after.
    const reserved = Math.min(RESERVED_A_READ, api.dailyPostLimit);
    // The reader's own day first, held in the same way.
    const settle = reader ? await reader.hold(reserved) : undefined;
    if (settle === null) return null;
    if (settle === "full") throw new XDayFull("The member's posts from X for the day are read");
    if (!(await reserve(db, api, now, reserved))) {
      await afterRead("giving the reader's hold back", () => settle?.(0));
      console.warn(`X daily read limit (${api.dailyPostLimit} posts) reached`);
      throw new XDayFull("The deployment's posts from X for the day are read");
    }
    const one = api.forOneRead();
    try {
      return await readAndKeep(db, one, postId, url, now, again, without);
    } finally {
      // X bills what it returned, also when the read then failed: booked either way, but for what
      // it returned before today (decision 1907).
      let read = one.returned.size;
      await afterRead("telling the day's posts apart", async () => {
        read = await newToday(db, now, one.returned);
      });
      // Each by itself: the day's count failing must not keep the reader's posts from being
      // booked, and neither may replace what the read answered.
      await afterRead("settling the day's count", () => spend(db, now, read - reserved));
      await afterRead("booking the reader's posts", () => settle?.(read));
    }
  } finally {
    await db
      .prepare("DELETE FROM x_capture_claims WHERE post_id = ? AND token = ?")
      .bind(postId, token)
      .run();
  }
}

/**
 * How many of these posts X had not returned yet today (UTC): what it bills. Notes them, and
 * forgets the days before.
 */
async function newToday(
  db: D1Database,
  now: number,
  returned: ReadonlySet<string>,
): Promise<number> {
  if (!returned.size) return 0;
  const [, noted] = await db.batch([
    db.prepare("DELETE FROM x_read_posts WHERE day < ?").bind(today(now)),
    db
      .prepare(
        `INSERT INTO x_read_posts (day, post_id) SELECT ?, value FROM json_each(?) WHERE true
         ON CONFLICT DO NOTHING`,
      )
      .bind(today(now), JSON.stringify([...returned])),
  ]);
  return noted?.meta.changes ?? returned.size;
}

/**
 * The bookkeeping around a read. A failure of it is logged and goes no further: thrown from the
 * `finally` of a read it would turn a capture that was read and kept into a failed save, and
 * hide the error of a read that failed. The log names no post and no member.
 */
async function afterRead(what: string, step: () => Promise<void> | undefined): Promise<void> {
  try {
    await step();
  } catch (error) {
    console.error(`X read: ${what} failed`, error);
  }
}

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

/**
 * What a read reserves before calling X: more than most reads cost (the post, its conversation's
 * first post, a short thread and its quoted posts), so saves at once rarely overshoot the limit,
 * while the day's last few posts stay usable. A long thread is settled upward after its read.
 */
const RESERVED_A_READ = 10;

/** Adds `posts` to today's count if that keeps it within the limit, in one statement. */
async function reserve(db: D1Database, api: XApi, now: number, posts: number): Promise<boolean> {
  if (posts <= 0 || posts > api.dailyPostLimit) return false; // a limit of 0 reads nothing
  const result = await db
    .prepare(
      `INSERT INTO x_reads (day, posts) VALUES (?, ?)
       ON CONFLICT (day) DO UPDATE SET posts = x_reads.posts + excluded.posts
       WHERE x_reads.posts + excluded.posts <= ?`,
    )
    .bind(today(now), posts, api.dailyPostLimit)
    .run();
  return result.meta.changes > 0;
}

/** Settles today's count: what a read really cost, less what it reserved. */
async function spend(db: D1Database, now: number, posts: number): Promise<void> {
  if (posts === 0) return;
  await db
    .prepare("UPDATE x_reads SET posts = MAX(0, posts + ?) WHERE day = ?")
    .bind(posts, today(now))
    .run();
}

/**
 * The whole copy that is kept of a post's thread, if any, whatever it was read in: an indexed
 * lookup in the table every member shares. Only a whole read is in that index, and a copy that
 * does not name the post is none of it: before decision 1610 a short read could take a whole
 * copy's place and leave the index as it was.
 */
async function wholeCopy(
  db: D1Database,
  postId: string,
): Promise<{ thread: XPostData[]; readAt: number; shortAt: number | null } | null> {
  const row = await db
    .prepare(
      `SELECT c.thread, c.post_ids, c.fetched_at, c.read_short_at FROM x_capture_posts p JOIN x_captures c ON c.post_id = p.capture_id
       WHERE p.post_id = ? AND c.removed_at IS NULL`,
    )
    .bind(postId)
    .first<CaptureRow & { post_ids: string; fetched_at: number; read_short_at: number | null }>();
  if (!row || !(JSON.parse(row.post_ids) as string[]).includes(postId)) return null;
  return {
    thread: JSON.parse(row.thread) as XPostData[],
    readAt: row.fetched_at,
    shortAt: row.read_short_at,
  };
}

/** The kept thread holding a post, if it is whole and holds all that is asked of X today. */
async function keptThread(
  db: D1Database,
  postId: string,
  now: number,
): Promise<XPostData[] | null> {
  const copy = await wholeCopy(db, postId);
  if (!copy) return null;
  const { thread } = copy;
  // A capture kept before #346 with an Article X gave no text for, or with an Article read in an
  // older layout, is read again, not reused.
  if (thread.some((post) => post.article && !post.article.html)) return null;
  if (thread.some((post) => post.article && post.article.layout !== ARTICLE_LAYOUT)) return null;
  // So is one whose video was kept before X was asked for its file (decision 1058).
  if (videoNotAsked(thread)) return null;
  // And one its author may have gone on with since.
  if (mayHaveGrown(copy, now)) return null;
  return thread;
}

/** A thread is taken to be finished when nothing was added for this long. */
const GROWS_FOR_MS = 7 * 86_400_000;
/** And is read again at most this often. */
const GROWN_LOOK_MS = 86_400_000;

/**
 * Whether a thread is to be read again for what its author added (decision 1908): its copy was
 * made less than a week after its newest post, and X was last asked a day ago or more. So a thread
 * that was whole a week after its last post is never read for this again, however old the copy.
 * One that was cut at the cap has its first posts, which is all it is kept for.
 */
function mayHaveGrown(
  { thread, readAt, shortAt }: { thread: XPostData[]; readAt: number; shortAt: number | null },
  now: number,
): boolean {
  if (thread.some((post) => post.missing)) return false;
  const newest = Math.max(...thread.map((post) => snowflakeTime(post.id).getTime()));
  return readAt - newest < GROWS_FOR_MS && now - Math.max(readAt, shortAt ?? 0) >= GROWN_LOOK_MS;
}

/** Whether a kept thread holds a video, its own or a quoted post's, read before files were asked for. */
function videoNotAsked(thread: XPostData[]): boolean {
  const unasked = (post: { media: XPostData["media"] }) =>
    post.media.some((media) => media.kind === "video" && !media.asked);
  return thread.some((post) => unasked(post) || (post.quoted ? unasked(post.quoted) : false));
}

/** The post an address is of, or null. */
export function postOf(url: string): string | null {
  try {
    return xPost(new URL(url))?.id ?? null;
  } catch {
    return null;
  }
}

/** A copy that is kept and is not whole: what the last read of this very post brought. */
async function shortCopy(db: D1Database, postId: string): Promise<XPostData[] | null> {
  const row = await db
    .prepare("SELECT thread FROM x_captures WHERE post_id = ? AND removed_at IS NULL")
    .bind(postId)
    .first<CaptureRow>();
  return row ? (JSON.parse(row.thread) as XPostData[]) : null;
}

/**
 * Whether X may have more of this address than what is kept, so that a link to it saved again is
 * read again into the item its member has (decisions 670, 752 and 1900): a thread whose search X
 * refused, an Article X gave without its text, a copy in an older layout, or a thread that may
 * have grown. One whose first posts are past the cap is not read again: it would end the same.
 */
export async function xCopyFallsShort(
  library: D1Database,
  url: string,
  now = Date.now(),
): Promise<boolean> {
  // Asked by a save's route, which may be answered in its member's own store.
  const db = registerOf(library);
  const post = postOf(url);
  if (!post) return false;
  if (await wholeCopy(db, post)) return (await keptThread(db, post, now)) === null;
  const short = await shortCopy(db, post);
  return short !== null && !short.some(({ missing }) => missing === "before");
}

/** Any copy that is kept of an address, whole or not, as its capture document. */
export async function anyCopy(library: D1Database, url: string): Promise<string | null> {
  const db = registerOf(library);
  const post = postOf(url);
  if (!post) return null;
  const thread = (await wholeCopy(db, post))?.thread ?? (await shortCopy(db, post));
  return thread?.length ? renderXCapture(thread, url) : null;
}

/** The step that writes an emptied item's content, and marks a snapshot that was overwritten. */
export const REMOVER = "x-compliance";

/**
 * Whether saving a kept link again reads X again (decisions 1900 and 1908): the kept copy is not
 * whole or may have grown, or the item was emptied for a post that went and what X still has of
 * the thread is kept by now. The item is the member's own: whoever asks found it in their library.
 * It is here and not in `x-compliance.ts` because what checks a link must not import that step: the
 * circle it closes leaves constants undefined.
 */
export async function xHasMore(
  library: D1Database,
  userId: string,
  itemId: string,
  url: string,
): Promise<boolean> {
  if (!postOf(url)) return false;
  if (await xCopyFallsShort(library, url)) return true;
  const emptied = await library
    .prepare(
      "SELECT 1 AS found FROM contents WHERE user_id = ? AND item_id = ? AND extractor_name = ?",
    )
    .bind(userId, itemId, REMOVER)
    .first<{ found: number }>();
  return emptied !== null && (await anyCopy(library, url)) !== null;
}

/** A claim older than this is taken over: the save holding it has died. */
const CLAIM_EXPIRES_MS = 60_000;
/** How long a second save waits for the first one's capture, and how often it looks. */
const WAIT_MS = 20_000;
const WAIT_STEP_MS = 250;

/** Claims a post for reading; false when another save holds a live claim on it. */
async function claim(db: D1Database, postId: string, token: string): Promise<boolean> {
  const now = Date.now();
  const result = await db
    .prepare(
      `INSERT INTO x_capture_claims (post_id, token, claimed_at) VALUES (?, ?, ?)
       ON CONFLICT (post_id) DO UPDATE SET token = excluded.token, claimed_at = excluded.claimed_at
       WHERE x_capture_claims.claimed_at < ?`,
    )
    .bind(postId, token, now, now - CLAIM_EXPIRES_MS)
    .run();
  return result.meta.changes > 0;
}

/**
 * Waits for the save holding the claim: its capture when it kept one, or null once this save
 * holds the claim itself (the other kept nothing, failed, or died) and should read. When the
 * other save is still reading after the wait, this one is retried later instead of paying too.
 */
async function waitForCapture(
  db: D1Database,
  postId: string,
  token: string,
  waitMs: number,
  now: number,
): Promise<XPostData[] | null> {
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
    const cached = await keptThread(db, postId, now);
    if (cached) return cached;
    if (await claim(db, postId, token)) return null;
  }
  throw new XReadInProgress(`Another save is still reading X post ${postId}`);
}

async function readAndKeep(
  db: D1Database,
  api: XApi,
  postId: string,
  url: string,
  now: number,
  again = false,
  without: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  let read: ReadThread | null;
  try {
    read = await readThread(api, postId, { newest: again });
  } catch (error) {
    // A rate limit or an outage: the stage is retried, since the page is an empty shell for X.
    // A post X does not show fails the save.
    if (transientXError(error) || error instanceof XPostUnavailable) throw error;
    console.error("X API refused the read; falling back to the page", error);
    return null;
  }
  const thread = read?.thread;
  if (!thread?.length) return null;
  // A thread without its first posts, or an Article X has no text for yet, is recorded (so the
  // compliance check covers it) but not offered to later saves, which read it again (decision
  // 667). So is one in which X still shows a post it reported as deleted.
  const reusable = read?.complete === true && !captureIds(thread).some((id) => without.has(id));
  // A read that is not whole never takes the place of a whole copy (decision 1610): a thread search
  // that fails for a moment would otherwise cost every member the thread they saved. The save is
  // given the copy that is kept, out of date as it is.
  if (!reusable) {
    if (again) return null;
    const whole = await wholeCopy(db, postId);
    if (whole) {
      // X was asked and gave less: not asked again for a while.
      await db
        .prepare(
          `UPDATE x_captures SET read_short_at = ?
           WHERE post_id = (SELECT capture_id FROM x_capture_posts WHERE post_id = ?)`,
        )
        .bind(now, postId)
        .run();
      return renderXCapture(whole.thread, url);
    }
  }
  // The copy this one replaces may name posts that this one does not: a post's older versions,
  // each with an id of its own, and posts that are gone from the thread. Their ids stay with the
  // capture, since an item can still hold them: the check for deleted posts goes on asking about
  // them, and finds the item when X reports one.
  const before = await db
    .prepare("SELECT post_ids, all_ids FROM x_captures WHERE post_id = ? AND removed_at IS NULL")
    .bind(postId)
    .first<{ post_ids: string; all_ids: string }>();
  const stays = (ids: string | undefined) =>
    (JSON.parse(ids ?? "[]") as string[]).filter((id) => !without.has(id));
  const earlier = stays(before?.post_ids);
  const threadIds = [...new Set([...earlier, postId, ...thread.map((p) => p.id)])];
  const allIds = [...new Set([...stays(before?.all_ids), postId, ...captureIds(thread)])];
  // Only what this copy holds is found in it: the post it was read for, the thread's posts, and
  // older versions of them.
  const versions = new Set(read?.versions);
  const holds = [
    ...new Set([postId, ...thread.map((p) => p.id), ...earlier.filter((id) => versions.has(id))]),
  ];
  await db.batch([
    db
      .prepare(
        `INSERT INTO x_captures (post_id, thread, post_ids, all_ids, fetched_at, checked_at, removed_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT (post_id) DO UPDATE SET thread = excluded.thread, post_ids = excluded.post_ids,
           all_ids = excluded.all_ids, fetched_at = excluded.fetched_at, removed_at = NULL,
           read_short_at = NULL, reread = NULL`,
      )
      .bind(postId, JSON.stringify(thread), JSON.stringify(threadIds), JSON.stringify(allIds), now),
    db.prepare("DELETE FROM x_capture_posts WHERE capture_id = ?").bind(postId),
    // Each of the thread's posts points at this capture (the newest read wins).
    ...(reusable ? holds : []).map((threadPostId) =>
      db
        .prepare(
          `INSERT INTO x_capture_posts (post_id, capture_id) VALUES (?, ?)
           ON CONFLICT (post_id) DO UPDATE SET capture_id = excluded.capture_id`,
        )
        .bind(threadPostId, postId),
    ),
  ]);
  return renderXCapture(thread, url);
}

/**
 * The capture as a read at `now` left it: the posts found in it, or null when that read did not
 * replace it with a whole copy.
 */
export async function replacedCopy(
  db: D1Database,
  captureId: string,
  now: number,
): Promise<string[] | null> {
  const { results } = await db
    .prepare(
      `SELECT p.post_id FROM x_captures c JOIN x_capture_posts p ON p.capture_id = c.post_id
       WHERE c.post_id = ? AND c.removed_at IS NULL AND c.fetched_at = ?`,
    )
    .bind(captureId, now)
    .all<{ post_id: string }>();
  return results.length ? results.map((row) => row.post_id) : null;
}

/** The posts this Worker may read from X in a day: its variable, or the default. */
export function xDailyPostLimit(env: { X_DAILY_POST_LIMIT?: string }): number {
  const limit = Number(env.X_DAILY_POST_LIMIT);
  return Number.isFinite(limit) && limit >= 0 && env.X_DAILY_POST_LIMIT
    ? limit
    : DEFAULT_DAILY_POST_LIMIT;
}

/**
 * Whether an answer of X's is a failure of the service, and of what kind. A 404 is none: by X's
 * own list of answers it says that what was asked for does not exist or was deleted, which is
 * the post's doing, and a link to a post that is gone is an ordinary thing to save. Counted as
 * failures, a few of those in a row would show a service that answers every call as failing. A
 * 400 stays one: it says the request itself is wrong, which is the app's to hear of.
 */
export function xFailure(status: number): IntegrationFailure | null {
  return status === 404 ? null : failureOfStatus(status);
}

/**
 * The client for this Worker, or null when no bearer token is set (X is then read as a page).
 * Every request it makes is written to the gateway's record of the service.
 */
export function xApiFor(
  env: Pick<Env, "DB"> & { X_API_BEARER_TOKEN?: string; X_DAILY_POST_LIMIT?: string },
): XApi | null {
  if (!env.X_API_BEARER_TOKEN) return null;
  return new XApi(env.X_API_BEARER_TOKEN, undefined, xDailyPostLimit(env), (ms, status) =>
    recordCall(env.DB, "x", ms, xFailure(status)),
  );
}

/** Posts read from X today (UTC), every member and the app's own upkeep together. */
export async function xPostsToday(library: D1Database, at = Date.now()): Promise<number> {
  const db = registerOf(library);
  const row = await db
    .prepare("SELECT posts FROM x_reads WHERE day = ?")
    .bind(today(at))
    .first<{ posts: number }>();
  return row?.posts ?? 0;
}
