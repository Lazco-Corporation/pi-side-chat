import { type Api, clampThinkingLevel, type Context, type Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "./child.ts";

/** One model call without tools that returns text: the reviewer's decision, or a handoff note. */

export interface TextCallRequest {
  modelRegistry: ModelRegistry;
  model: Model<Api>;
  /** Clamped to what the model supports. */
  effort: ThinkingLevel;
  systemPrompt: string;
  prompt: string;
  signal?: AbortSignal;
}

export type TextCallResult = { ok: true; text: string } | { ok: false; aborted: boolean; error: string };

function textOf(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

/** Never rejects: a failure or an abort comes back as a result. */
export async function callModelForText(request: TextCallRequest): Promise<TextCallResult> {
  if (request.signal?.aborted) return { ok: false, aborted: true, error: "Cancelled." };
  const effort = clampThinkingLevel(request.model, request.effort) as ThinkingLevel;
  const context: Context = {
    systemPrompt: request.systemPrompt,
    messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
  };
  try {
    const stream = request.modelRegistry.streamSimple(request.model, context, {
      ...(effort !== "off" ? { reasoning: effort } : {}),
      ...(request.signal ? { signal: request.signal } : {}),
    });
    const message = await stream.result();
    if (message.stopReason === "aborted") return { ok: false, aborted: true, error: "Cancelled." };
    if (message.stopReason === "error") return { ok: false, aborted: false, error: message.errorMessage ?? "unknown error" };
    return { ok: true, text: textOf(message.content as readonly { type: string; text?: string }[]) };
  } catch (error) {
    if (request.signal?.aborted) return { ok: false, aborted: true, error: "Cancelled." };
    return { ok: false, aborted: false, error: error instanceof Error ? error.message : String(error) };
  }
}
