import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { buildCandidatesPrompt, candidatesSchema, CANDIDATES_SYSTEM_PROMPT } from "@/ai/prompts/ja";
import { DEFAULT_MODEL, responseText, type MessagesClient } from "@/ai/organize";

export type CandidateInput = { question: string; rawText: string; recentTitles: string[] };
/** Up to 3 short answers for a night-review question. Never throws: no answer is just []. */
export type Candidater = (input: CandidateInput) => Promise<string[]>;

const MAX = 3;
const parsed = z.object({ candidates: z.array(z.string()) });

export function cleanCandidates(list: string[]): string[] {
  const out: string[] = [];
  for (const c of list.map((x) => [...x.trim()].slice(0, 30).join(""))) if (c && !out.includes(c)) out.push(c);
  return out.slice(0, MAX);
}

export function anthropicCandidater(opts: { client?: MessagesClient } = {}): Candidater | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!opts.client && !apiKey) return null;
  const client: MessagesClient = opts.client ?? new Anthropic({ apiKey, timeout: 8_000, maxRetries: 0 });
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  return async (input) => {
    if (input.recentTitles.length === 0) return [];
    try {
      const res = await client.messages.create({
        model,
        max_tokens: 512,
        thinking: { type: "disabled" },
        system: CANDIDATES_SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildCandidatesPrompt(input) }],
        output_config: { format: { type: "json_schema", schema: candidatesSchema }, effort: "low" },
      });
      const r = parsed.safeParse(JSON.parse(responseText(res)));
      return r.success ? cleanCandidates(r.data.candidates) : [];
    } catch (e) {
      console.error("candidates failed", (e as Error)?.name ?? e);
      return [];
    }
  };
}

/** Deterministic stand-in for e2e (ORGANIZER=fake): the first two other titles. */
export const fakeCandidater: Candidater = async ({ recentTitles }) => cleanCandidates(recentTitles.slice(0, 2));

let testCandidater: Candidater | null | undefined;
export function setCandidaterForTests(c: Candidater | null | undefined) {
  testCandidater = c;
}

export function currentCandidater(): Candidater | null {
  if (testCandidater !== undefined) return testCandidater;
  if (process.env.ORGANIZER === "fake") return fakeCandidater;
  return anthropicCandidater();
}
