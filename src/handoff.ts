import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "./child.ts";
import { callModelForText } from "./modelText.ts";

/**
 * The handoff note: the side chat model's summary of the side chat for the main agent.
 *
 * The main agent gets this note instead of the whole side chat, so its context gets the findings,
 * not the conversation that led to them.
 */

/** A handoff is a short summary, so the lowest effort that reads well keeps the wait short. */
export const HANDOFF_EFFORT: ThinkingLevel = "low";
export const HANDOFF_MAX_CHARS = 6_000;

const HANDOFF_SYSTEM_PROMPT = [
  "You write a handoff note from a side chat to the main agent of a coding assistant.",
  "The side chat ran beside the main agent, in the same working directory. The main agent did not see it.",
  "",
  "Write only what the main agent needs:",
  "- What the user wanted to know or do.",
  "- The findings, with file paths, symbols, line numbers, and commands where the side chat gave them.",
  "- Decisions and conclusions.",
  "- Files that the side chat changed, and commands that changed state.",
  "- Open questions.",
  "",
  "Leave out greetings, the steps of the search, and what the main agent already knows.",
  "Do not add facts that the side chat did not state.",
  "Write short Markdown bullets under these headings when they apply: Findings, Changes, Open questions.",
  "Use at most 300 words. Reply with the note only.",
].join("\n");

export interface HandoffRequest {
  modelRegistry: ModelRegistry;
  model: Model<Api>;
  title: string;
  /** The side chat after its starting point, from `renderSideChatDelta`. */
  delta: string;
  /** The user's instruction that goes with the note, if any. */
  instruction?: string;
  signal?: AbortSignal;
}

export type HandoffResult = { ok: true; note: string } | { ok: false; aborted: boolean; error: string };

export function buildHandoffPrompt(request: Pick<HandoffRequest, "title" | "delta" | "instruction">): string {
  const instruction = request.instruction?.trim();
  return [
    `Side chat title: ${request.title}`,
    "",
    instruction
      ? `The user sends this instruction to the main agent with the note, so focus the note on it:\n${instruction}`
      : "The note waits for the user's next message to the main agent.",
    "",
    "Side chat:",
    request.delta,
  ].join("\n");
}

export async function writeHandoff(request: HandoffRequest): Promise<HandoffResult> {
  const result = await callModelForText({
    modelRegistry: request.modelRegistry,
    model: request.model,
    effort: HANDOFF_EFFORT,
    systemPrompt: HANDOFF_SYSTEM_PROMPT,
    prompt: buildHandoffPrompt(request),
    ...(request.signal ? { signal: request.signal } : {}),
  });
  if (!result.ok) return result;
  const note = result.text.trim();
  if (note.length === 0) return { ok: false, aborted: false, error: "The model wrote an empty note." };
  return { ok: true, note: note.length <= HANDOFF_MAX_CHARS ? note : `${note.slice(0, HANDOFF_MAX_CHARS - 1)}…` };
}
