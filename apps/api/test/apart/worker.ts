/**
 * Uses each package the API keeps apart from its main file once, in the bundle Wrangler makes with
 * the API's own settings (scripts/try-apart.ts, #1233). The other tests use the packages themselves.
 * Each answer is fixed, so that a package that loads and does nothing is found too.
 */
import { extractPdf } from "@library/extractor/documents";
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { createAI } from "agents/models/pi-ai";
import { samplePaper } from "../../../../packages/extractor/test/make-pdf";

const events = (list: unknown[]) =>
  new Response(
    list
      .map((event) => {
        const type = (event as { type?: string }).type;
        return `${type ? `event: ${type}\n` : ""}data: ${JSON.stringify(event)}\n\n`;
      })
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

/** What each provider streams for one short answer, in its own shape. */
const STREAMS: Record<string, () => Response> = {
  anthropic: () =>
    events([
      {
        type: "message_start",
        message: {
          id: "m",
          type: "message",
          role: "assistant",
          model: "m",
          content: [],
          stop_reason: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]),
  google: () =>
    events([
      {
        candidates: [
          {
            content: { role: "model", parts: [{ text: "Hello" }] },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      },
    ]),
  "@cf": () =>
    events([
      { id: "c", choices: [{ index: 0, delta: { content: "Hello" }, finish_reason: "stop" }] },
    ]),
};

/** A model's answer through the Librarian's adapter, with a stand-in where AI Gateway is. */
async function answer(model: string): Promise<string> {
  const stream = STREAMS[model.split("/")[0] ?? ""];
  if (!stream) throw new Error(`no stream for ${model}`);
  const ai = createAI({ binding: { run: async () => stream() } as never, id: "library" });
  const said = await ai.provider
    .streamSimple(
      ai(model) as never,
      { messages: [{ role: "user", content: "Hi", timestamp: 0 }] } as never,
      {} as never,
    )
    .result();
  const text = said.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  return text || `${said.stopReason}: ${said.errorMessage}`;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const models = (await request.json()) as string[];
    const passkey = await generateAuthenticationOptions({ rpID: "localhost" });
    const refused = await verifyAuthenticationResponse({
      response: { id: "a", rawId: "b", type: "public-key" } as never,
      expectedChallenge: "c",
      expectedOrigin: "d",
      expectedRPID: "e",
      credential: {} as never,
    }).then(
      () => "let in",
      (error: Error) => error.message,
    );
    const pdf = await extractPdf(samplePaper());
    return Response.json({
      challenge: passkey.challenge.length,
      refused,
      pdf: pdf.pageCount,
      title: JSON.stringify(pdf.blocks[0]).includes("Queues for Personal Libraries"),
      models: Object.fromEntries(
        await Promise.all(models.map(async (model) => [model, await answer(model)])),
      ),
    });
  },
};
