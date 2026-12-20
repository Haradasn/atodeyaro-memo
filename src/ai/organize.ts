import Anthropic from "@anthropic-ai/sdk";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import { z } from "zod";
import { TITLE_MAX } from "@/memos/limits";
import { buildUserPrompt, DEFAULT_CATEGORIES, outputSchema, SYSTEM_PROMPT } from "@/ai/prompts/ja";

export type Organized = {
  title: string;
  category: string;
  deadline: string | null; // YYYY-MM-DD, Asia/Tokyo
  effortMinutes: number | null;
  ambiguousTerms: string[];
  clarifyQuestion: string | null;
};

export type OrganizerInput = {
  rawText: string;
  place: string | null;
  createdAt: Date;
  now: Date;
  categories: string[];
  /** What the user added later (oldest first): restatements that win over the original. */
  notes?: { text: string; createdAt: Date }[];
  /** The user's answer to the night review's question about this memo. */
  clarification?: { question: string; answer: string } | null;
};
export type Organizer = (input: OrganizerInput) => Promise<Organized>;

export { DEFAULT_CATEGORIES };

export const DEFAULT_MODEL = "claude-haiku-5-5";

/** The model refused, ran out of tokens, or returned something that does not fit the schema. */
export class OrganizeError extends Error {
  constructor(
    readonly reason: "refusal" | "max_tokens" | "no_text" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "OrganizeError";
  }
}

/** The slice of the SDK client we use; tests pass a fake. */
export type MessagesClient = { messages: { create(params: MessageCreateParamsNonStreaming): Promise<Message> } };

const orNull = (s: string | null) => (s === null || s.trim() === "" ? null : s.trim());

/** The prompt asks for about 40 characters; a longer title is kept whole. Only a runaway one is cut, and it shows. */
function fitTitle(t: string): string {
  if (t.length <= TITLE_MAX) return t;
  let out = "";
  for (const c of t) {
    if (out.length + c.length > TITLE_MAX - 1) break;
    out += c;
  }
  return `${out}…`;
}

function organizedSchema(categories: string[]) {
  return z.object({
    title: z.string().trim().min(1).transform(fitTitle),
    category: z.string().refine((c) => categories.includes(c), "unknown category"),
    deadline: z.string().nullable(),
    effortMinutes: z.number().nullable().transform((n) => (n !== null && Number.isInteger(n) && n >= 1 && n <= 10080 ? n : null)),
    ambiguousTerms: z.array(z.string().trim().min(1)).transform((a) => a.slice(0, 3)),
    clarifyQuestion: z.string().nullable().transform((s) => (s === null ? null : orNull(s))),
  });
}

/** Parses and validates the model's JSON text. Throws OrganizeError("invalid") on any mismatch. */
export function parseOrganized(text: string, categories: string[]): Organized {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new OrganizeError("invalid", "response is not JSON");
  }
  const r = organizedSchema(categories).safeParse(json);
  if (!r.success) throw new OrganizeError("invalid", r.error.message);
  const o = r.data;
  return { ...o, clarifyQuestion: o.ambiguousTerms.length === 0 ? null : o.clarifyQuestion };
}

/** Extracts the JSON text from a response, after checking stop_reason. */
export function responseText(res: Pick<Message, "stop_reason" | "content">): string {
  if (res.stop_reason === "refusal") throw new OrganizeError("refusal", "the model refused");
  if (res.stop_reason === "max_tokens") throw new OrganizeError("max_tokens", "response was cut off");
  const block = res.content.find((b) => b.type === "text");
  if (!block || block.type !== "text") throw new OrganizeError("no_text", "no text block in response");
  return block.text;
}

/** null when no API key is configured (the app then leaves memos as they were said). */
export function anthropicOrganizer(opts: { apiKey?: string; model?: string; client?: MessagesClient } = {}): Organizer | null {
  const apiKey = opts.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!opts.client && !apiKey) return null;
  const client: MessagesClient = opts.client ?? new Anthropic({ apiKey, timeout: 20_000, maxRetries: 1 });
  const model = opts.model ?? (process.env.ANTHROPIC_MODEL || DEFAULT_MODEL);
  return async (input) => {
    const res = await client.messages.create({
      model,
      max_tokens: 2048,
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserPrompt(input) }],
      output_config: { format: { type: "json_schema", schema: outputSchema(input.categories) }, effort: "low" },
    });
    return parseOrganized(responseText(res), input.categories);
  };
}
