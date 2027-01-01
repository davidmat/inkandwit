/**
 * Concept pages (docs/product-spec.md; decision 27): generated pages about one idea, regenerated
 * as highlights arrive. A new highlight joins the existing concept pages the cascade says it bears
 * on; when it joins none but is linked to other highlights, the `relate` workload may name a new
 * concept that covers them. The generated body never contains the owner's notes, which are kept
 * apart and shown beside it.
 */
import { z } from "zod";
import { cascade } from "./cascade.ts";
import type { Models, Questions } from "./models.ts";
import thresholds from "./thresholds.json" with { type: "json" };

export interface ConceptSummary {
  id: string;
  title: string;
  description: string;
}

export interface ConceptPassage {
  /** The highlight's ID, cited in the body as [n] by its position in the list. */
  id: string;
  quote: string;
  note: string | null;
  itemTitle: string | null;
}

/** The bounded questions and the case for filing a passage under concept pages. */
export function conceptQuestions(
  passage: Pick<ConceptPassage, "quote" | "note" | "itemTitle">,
  concepts: Pick<ConceptSummary, "title" | "description">[],
): { state: string; questions: Questions } {
  const questions: Questions = {};
  concepts.forEach((concept, i) => {
    questions[`concept_${i}`] = {
      type: "noul",
      instructions: `Does the passage say something substantive about the concept "${concept.title}" (${concept.description})?`,
    };
  });
  return {
    state: `Passage${passage.itemTitle ? ` (from "${passage.itemTitle}")` : ""}:\n${passage.quote}${passage.note ? `\n\nThe owner's note: ${passage.note}` : ""}`,
    questions,
  };
}

/** Which existing concept pages a highlight bears on. */
export async function matchConcepts(
  models: Models,
  passage: ConceptPassage,
  concepts: ConceptSummary[],
): Promise<string[]> {
  if (!concepts.length) return [];
  const { state, questions } = conceptQuestions(passage, concepts);
  const result = await cascade(models, {
    state,
    questions,
    thresholds: { default: thresholds.concept },
    escalateTo: "relate",
    priority: "optional",
  });
  return concepts.filter((_, i) => result.answers[`concept_${i}`]?.value === true).map((c) => c.id);
}

export const ProposedConcept = z.object({
  title: z.string().min(1).max(80).nullable(),
  description: z.string().max(300).default(""),
});

/** Names a concept the passages share, or null when they share none worth a page. */
export async function proposeConcept(
  models: Models,
  passages: ConceptPassage[],
  existingTitles: string[],
): Promise<{ title: string; description: string } | null> {
  const reply = await models.chatJson(
    "relate",
    [
      {
        role: "system",
        content: [
          "These passages from a personal library were linked to each other.",
          "If they share one specific idea worth its own page (a technique, principle, phenomenon or debate, not a broad field), name it:",
          '{"title": "<short English name, title case>", "description": "<one sentence defining it>"}.',
          'Otherwise reply {"title": null}. Do not repeat an existing concept page. Reply with JSON only.',
        ].join(" "),
      },
      {
        role: "user",
        content: `${existingTitles.length ? `Existing concept pages: ${existingTitles.join(", ")}\n\n` : ""}${formatPassages(passages)}`,
      },
    ],
    "optional",
    { maxTokens: 200, check: (value) => ProposedConcept.parse(value) },
  );
  if (!reply.title) return null;
  if (existingTitles.some((t) => t.toLowerCase() === reply.title?.toLowerCase())) return null;
  return { title: reply.title, description: reply.description };
}

/** Writes a concept page's generated body (Markdown) from its passages. */
export async function writeConceptPage(
  models: Models,
  concept: { title: string; description: string },
  passages: ConceptPassage[],
): Promise<string> {
  const body = await models.chat(
    "relate",
    [
      {
        role: "system",
        content: [
          "You write a concept page in a personal library: a short, well-organised explanation of one idea built only from the owner's highlighted passages.",
          "Use Markdown with a few ## sections. Cite passages as [n] after the sentences they support. Say where passages disagree.",
          "Do not invent facts beyond the passages. Do not include a title heading. Write in English, quoting passages in their own language.",
        ].join(" "),
      },
      {
        role: "user",
        content: `Concept: ${concept.title}${concept.description ? ` (${concept.description})` : ""}\n\n${formatPassages(passages)}`,
      },
    ],
    "optional",
    { maxTokens: 1_500 },
  );
  return body.replace(/^```(?:markdown|md)?\n([\s\S]*)\n```\s*$/, "$1").trim();
}

function formatPassages(passages: ConceptPassage[]): string {
  return passages
    .map(
      (p, i) =>
        `[${i + 1}]${p.itemTitle ? ` from "${p.itemTitle}"` : ""}: ${p.quote}${p.note ? `\n    Owner's note: ${p.note}` : ""}`,
    )
    .join("\n");
}
