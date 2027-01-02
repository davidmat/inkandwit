/** The speech models' requests and answers (decision 1990). */
import { describe, expect, it } from "vitest";
import { bindingBody, heardLanguage, readSpeech, speechBody, WHOLE_BYTES } from "../src/index.ts";

const audio = new Uint8Array([1, 2, 3]);

describe("what a speech model is asked", () => {
  it("is in the shape its provider takes", () => {
    expect(speechBody("whisper", audio, { language: "nl", mediaType: "audio/ogg" })).toEqual({
      audio: "AQID",
      language: "nl",
    });
    expect(speechBody("deepgram", audio, { mediaType: "audio/ogg" })).toEqual({
      audio: { body: audio, contentType: "audio/ogg" },
      detect_language: true,
      punctuate: true,
    });
    expect(speechBody("deepgram", audio, { language: "nl" })).toEqual({
      audio: { body: audio, contentType: "audio/mpeg" },
      language: "nl",
      punctuate: true,
    });
    expect(speechBody("xai", audio, { language: "nl", mediaType: "audio/mp4" })).toEqual({
      file: "data:audio/mp4;base64,AQID",
    });
  });

  it("goes as a stream, past the gateway, to a model that takes no text for sound", async () => {
    const sent = bindingBody(speechBody("deepgram", audio, { language: "nl" }));
    expect(sent.direct).toBe(true);
    const body = sent.body as { audio: { body: ReadableStream; contentType: string } };
    expect(body).toMatchObject({ language: "nl", audio: { contentType: "audio/mpeg" } });
    expect(new Uint8Array(await new Response(body.audio.body).arrayBuffer())).toEqual(audio);
    for (const protocol of ["whisper", "xai"] as const) {
      const other = speechBody(protocol, audio, {});
      expect(bindingBody(other)).toEqual({ body: other, direct: false });
    }
  });

  it("says what the file is by its first bytes, where nobody said", () => {
    const ogg = new TextEncoder().encode("OggS\0");
    expect(speechBody("deepgram", ogg, {})).toMatchObject({ audio: { contentType: "audio/ogg" } });
  });

  it("fits in the 25 MB xAI takes once the largest file is written as text", () => {
    expect(Math.ceil(WHOLE_BYTES.xai / 3) * 4).toBeLessThan(25_200_000);
  });
});

const words = [
  { word: "hello", start: 0.5, end: 0.9 },
  { word: "there", start: 1, end: 1.4 },
  { word: "we", start: 1.6, end: 1.8 },
  { word: "begin", start: 1.9, end: 2.3 },
  { word: "now", start: 6, end: 6.4 },
];

describe("what a speech model answers", () => {
  it("is a line for each sentence, with a new one after a silence (Deepgram)", () => {
    const answer = {
      metadata: { duration: 8.2 },
      results: {
        channels: [
          {
            detected_language: "en",
            alternatives: [{ transcript: "Hello there. We begin now", words }],
          },
        ],
      },
    };
    expect(readSpeech("deepgram", answer)).toEqual({
      cues: [
        { start: 0.5, end: 1.4, text: "Hello there." },
        { start: 1.6, end: 2.3, text: "We begin" },
        { start: 6, end: 6.4, text: "now" },
      ],
      duration: 8.2,
      language: "en",
    });
  });

  it("is read from inside `result`, with its language's name as a code (xAI)", () => {
    const answer = {
      state: "Completed",
      result: {
        text: "Goedemorgen allemaal.",
        language: "Dutch",
        duration: 2.5,
        words: [
          { text: "Goedemorgen", start: 0, end: 1 },
          { text: "allemaal.", start: 1.1, end: 2 },
        ],
      },
    };
    expect(readSpeech("xai", answer)).toEqual({
      cues: [{ start: 0, end: 2, text: "Goedemorgen allemaal." }],
      duration: 2.5,
      language: "nl",
    });
  });

  it("is no space between words of a language that has none", () => {
    const answer = {
      text: "今天 好。",
      words: [
        { text: "今天", start: 0, end: 1 },
        { text: "好。", start: 1, end: 2 },
      ],
    };
    expect(readSpeech("xai", answer)?.cues).toEqual([{ start: 0, end: 2, text: "今天好。" }]);
  });

  it("is silence when the text is empty, and nothing when there is none", () => {
    const silent = { results: { channels: [{ alternatives: [{ transcript: "", words: [] }] }] } };
    expect(readSpeech("deepgram", silent)?.cues).toEqual([]);
    expect(readSpeech("whisper", { text: "" })?.cues).toEqual([]);
    for (const protocol of ["whisper", "deepgram", "xai"] as const)
      expect(readSpeech(protocol, {})).toBeNull();
  });
});

it("a language is known by its code or its English name", () => {
  expect(heardLanguage("pt-BR")).toBe("pt-BR");
  expect(heardLanguage("English")).toBe("en");
  expect(heardLanguage("Hebrew")).toBe("he");
  expect(heardLanguage("Indonesian")).toBe("id");
  expect(heardLanguage("Something else")).toBeNull();
  expect(heardLanguage(undefined)).toBeNull();
});
