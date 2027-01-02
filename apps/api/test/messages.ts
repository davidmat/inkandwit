import type { PipelineMessage } from "../src/pipeline";
import { CANARY, type Library } from "./isolation-seed";

/**
 * A queue message carries the person and the thing by id. One that names Alice's thing under
 * Bob's account does nothing. A new stage does not compile until it has a message here.
 */
export const MESSAGES: {
  [Stage in PipelineMessage["stage"]]: (bobId: string, a: Library) => PipelineMessage[];
} = {
  snapshot: (userId, a) => [{ stage: "snapshot", userId, itemId: a.item }],
  extract: (userId, a) => [{ stage: "extract", userId, itemId: a.item }],
  transcribe: (userId, a) => [{ stage: "transcribe", userId, itemId: a.item }],
  enrich: (userId, a) => [{ stage: "enrich", userId, itemId: a.item }],
  visual: (userId, a) => [{ stage: "visual", userId, itemId: a.item, requested: true }],
  media: (userId, a) => [
    {
      stage: "media",
      userId,
      itemId: a.item,
      src: `https://media.example/${CANARY}.mp3`,
      requested: true,
    },
  ],
  picture: (userId, a) => [{ stage: "picture", userId, itemId: a.item, picture: "a".repeat(64) }],
  connect: (userId, a) => [{ stage: "connect", userId, itemId: a.item, highlightId: a.highlight }],
  index: (userId, a) => [{ stage: "index", userId, noteId: a.note }],
  ground: (userId, a) => [{ stage: "ground", userId, pitchId: a.pitch, check: 1 }],
  check: (userId, a) => [{ stage: "check", userId, sourceId: a.source }],
  // Names no thing: it goes through the library of the person it names.
  reembed: () => [],
  // Names no thing either, and nobody asked for Bob's library to be moved: it does nothing.
  move: (userId) => [{ stage: "move", userId }],
};
