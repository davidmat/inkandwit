/**
 * The Chat stream polls one cheap query and reads the whole message only when more than its text
 * changed (decisions 291 and 324), so a five-minute stream stays under D1's per-request query
 * limit, and the answer arrives word by word as the Librarian writes it.
 */
import { env } from "cloudflare:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ChatMessage, ChatSent } from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import { agentHost } from "../src/agent/host";
import { generatedText, partialToShow } from "../src/agent/tasks/chat";
import { Cards } from "../src/cards";
import { Chat, partialText } from "../src/chat";
import { call, createUser, resetModels } from "./helpers";

const recorded = agentHost.provider;
afterEach(() => {
  if (recorded) agentHost.provider = recorded;
  resetModels();
});

describe("a Chat message's version", () => {
  it("moves with its steps, status and cards; its text is carried in the same query", async () => {
    const { id: userId } = await createUser();
    const chat = new Chat(env.DB, userId);
    const { answer } = await chat.send("What did I save on retries?");
    const keys = [(await chat.version(answer.id))?.key];
    expect((await chat.version(answer.id))?.key).toBe(keys[0]);

    await chat.addSteps(answer.id, ["Searched the library"]);
    keys.push((await chat.version(answer.id))?.key);
    // Text written as it is generated changes the text, not the key.
    await chat.writePartial(answer.id, "You saved one");
    expect(await chat.version(answer.id)).toMatchObject({
      key: keys[1],
      body: "You saved one",
    });
    await new Cards(env.DB, userId).post({
      kind: "insight",
      body: "Two of your saves disagree on backoff.",
      chatMessageId: answer.id,
      origin: "chat",
    });
    keys.push((await chat.version(answer.id))?.key);
    await chat.finish(answer.id, "You saved one article on retries.");
    keys.push((await chat.version(answer.id))?.key);
    // A partial that arrives after the answer is finished changes nothing.
    await chat.writePartial(answer.id, "You saved");
    expect((await chat.version(answer.id))?.body).toBe("You saved one article on retries.");

    expect(new Set(keys).size).toBe(keys.length);
    expect(await chat.version("not-a-message")).toBeNull();
    // Another user's message has no version for this user.
    const other = await createUser("Someone else");
    expect(await new Chat(env.DB, other.id).version(answer.id)).toBeNull();
  });
});

describe("words written before a tool call", () => {
  it("are taken back, and a finished answer is never cleared (acceptance round 1)", async () => {
    const { id: userId } = await createUser();
    const chat = new Chat(env.DB, userId);
    const { answer } = await chat.send("What's the bitter lesson about again?");
    await chat.writePartial(answer.id, "The search failed, let me try again");
    await chat.clearPartial(answer.id);
    expect((await chat.version(answer.id))?.body).toBe("");
    await chat.finish(answer.id, "Rich Sutton's essay on general methods.");
    await chat.clearPartial(answer.id);
    expect((await chat.version(answer.id))?.body).toBe("Rich Sutton's essay on general methods.");
  });
});

describe("an answer being written", () => {
  it("is shown without citation marks, unfinished marks or the part from outside the library", () => {
    expect(partialText("Add jitter [item:abc] and back")).toBe("Add jitter and back");
    expect(partialText("Add jitter [highlight:ab")).toBe("Add jitter");
    expect(partialText("Add jitter [item:a].\nOutside the library: AWS says")).toBe("Add jitter.");
    expect(partialText("Add jitter.\nOutside the")).toBe("Add jitter.");
    expect(partialText("Add jitter.\nOut of interest")).toBe("Add jitter.\nOut of interest");
  });

  it("never shows a turn that calls a tool, or a late update of one that did", () => {
    const live = (turns: number, content: { type: string; text?: string }[]) => ({
      run: { turns },
      generation: { message: { content } },
    });
    const aside = "The search failed, let me try again.";
    expect(partialToShow(live(0, [{ type: "text", text: "The search" }]), 0)).toBe("The search");
    expect(
      partialToShow(live(0, [{ type: "text", text: aside }, { type: "toolCall" }]), 0),
    ).toBeNull();
    // A late update of a turn that has ended with a tool call is not written back.
    expect(partialToShow(live(0, [{ type: "text", text: "The search" }]), 1)).toBeNull();
    // The next turn streams, even when it opens with the same words.
    expect(partialToShow(live(1, [{ type: "text", text: "The search" }]), 1)).toBe("The search");
  });

  it("is read from Pi's live document", () => {
    expect(generatedText(undefined)).toBe("");
    expect(
      generatedText({
        generation: {
          message: {
            content: [
              { type: "thinking", thinking: "hm" },
              { type: "text", text: "Add " },
              { type: "text", text: "jitter" },
            ],
          },
        },
      }),
    ).toBe("Add jitter");
  });

  it("streams word by word to the owner, then the finished answer", async () => {
    const { cookie } = await createUser();
    // A model that writes about 40 words a second, as a provider streams them.
    const slow = fauxProvider({
      provider: "slow",
      models: [{ id: "librarian" }],
      tokensPerSecond: 60,
      tokenSize: { min: 3, max: 6 },
    });
    agentHost.provider = { provider: slow.provider, model: { provider: "slow", id: "librarian" } };
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    slow.setResponses([() => fauxAssistantMessage(`${words}.`)]);

    const sent = await call("/chat", {
      method: "POST",
      cookie,
      body: JSON.stringify({ body: "Say something long." }),
    });
    const { answer } = ChatSent.parse(await sent.json());
    const events = await (await call(`/chat/${answer.id}/stream`, { cookie })).text();
    const messages = events
      .split("\n\n")
      .filter((e) => e.startsWith("event: message"))
      .map((e) => ChatMessage.parse(JSON.parse(e.split("data: ")[1] ?? "{}")));
    const partial = messages.filter((m) => m.status === "answering" && m.body);
    // The answer came in pieces before it was finished, and it only grew.
    expect(partial.length).toBeGreaterThanOrEqual(3);
    for (const m of partial) expect(words.startsWith(m.body)).toBe(true);
    expect(messages.at(-1)).toMatchObject({ status: "done", body: `${words}.` });
  }, 30_000);
});
