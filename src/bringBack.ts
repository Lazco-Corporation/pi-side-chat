import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { digestLines } from "./context.ts";

/**
 * Bring back: what the main thread gets from a side chat when the user asks for it.
 *
 * The side chat model first writes a handoff note from the side chat (see `handoff.ts`).
 * With an instruction, the note and the instruction go to the main agent at once, as one user
 * message: it starts a run, or steers a run in progress. Without one, the note waits for the
 * user's next message in the main thread, so the user decides what the main agent does with it.
 * Only one note can wait at a time, so two notes never pile up unseen.
 */

export const BRING_BACK_MESSAGE_TYPE = "side-chat-bring-back";
/** The custom entry in the side chat that records a bring back, so the transcript can show a hint line. */
export const BRING_BACK_ENTRY_TYPE = "side-chat-brought-back";
/** One message of the side chat keeps this many characters in the handoff input. */
export const BRING_BACK_ITEM_MAX_CHARS = 4_000;
/** The handoff input stays under this size, keeping the newest part. */
export const BRING_BACK_MAX_CHARS = 20_000;

export interface PendingBringBack {
  sideChatId: string;
  title: string;
  text: string;
}

export interface BringBackCheck {
  sideChatId: string;
  /** True when the user typed an instruction, which goes to the main agent at once. */
  hasInstruction: boolean;
  mainIsIdle: boolean;
  mainHasQueuedMessages: boolean;
  sideChatBusy: boolean;
  hasFinishedReply: boolean;
  writingHandoff: boolean;
  pending: PendingBringBack | undefined;
}

/** Why Bring back is not available now, or null when it is. */
export function bringBackBlockedReason(check: BringBackCheck): string | null {
  if (check.sideChatBusy) return "Available when the side chat is idle.";
  if (check.writingHandoff) return "The handoff note is being written. Press Ctrl+C to stop it.";
  if (!check.hasFinishedReply) return "Available after a finished reply.";
  if (check.hasInstruction) return null;
  if (!check.mainIsIdle || check.mainHasQueuedMessages) {
    return "The main thread is running. Type an instruction, then press Ctrl+B to send it now.";
  }
  if (check.pending && check.pending.sideChatId !== check.sideChatId) {
    return `Side chat "${check.pending.title}" already waits to go back. Send a message in the main thread first.`;
  }
  return null;
}

/** True when the newest reply of the side chat ended normally. */
export function hasFinishedReply(entries: readonly SessionEntry[]): boolean {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry?.type !== "message") continue;
    const message = entry.message as unknown as Record<string, unknown>;
    if (message.role === "assistant") return message.stopReason === "stop";
  }
  return false;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

function clip(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars - 1)}…`;
}

/** A labeled block whose later lines are indented under the label, so a reply keeps its lines. */
function block(label: string, text: string): string {
  return `- ${label}: ${clip(text, BRING_BACK_ITEM_MAX_CHARS).replace(/\n/g, "\n  ")}`;
}

/** The blocks of one side chat entry: the messages in full, the calls as one line each. */
function deltaBlocks(entry: SessionEntry): string[] {
  if (entry.type !== "message") return [];
  const message = entry.message as unknown as Record<string, unknown>;
  if (message.role === "user") {
    const text = textOf(message.content);
    return text.trim().length === 0 ? [] : [block("User", text)];
  }
  if (message.role === "assistant") {
    const text = textOf(message.content);
    const calls = digestLines(entry).filter((line) => !line.startsWith("- Assistant:"));
    return [...(text.trim().length === 0 ? [] : [block("Assistant", text)]), ...calls];
  }
  return [];
}

/** What the side chat said and did after its starting point: the input of the handoff note. */
export function renderSideChatDelta(entries: readonly SessionEntry[]): string {
  const truncatedLine = "- Earlier items truncated.";
  let remaining = BRING_BACK_MAX_CHARS - truncatedLine.length - 1;
  const all = entries.flatMap(deltaBlocks);
  const kept: string[] = [];
  let truncated = false;
  for (let index = all.length - 1; index >= 0; index--) {
    const item = all[index] as string;
    if (item.length + 1 > remaining) {
      truncated = true;
      break;
    }
    kept.unshift(item);
    remaining -= item.length + 1;
  }
  return [...(truncated ? [truncatedLine] : []), ...kept].join("\n");
}

/** The note that waits for the user's next message in the main thread. */
export function waitingNote(title: string, handoff: string): string {
  return [
    `Handoff from side chat "${title}".`,
    "The user talked with a side chat beside the main thread. Use what is relevant to the next message.",
    "",
    handoff,
  ].join("\n");
}

/** The user message that carries an instruction and the handoff note to the main agent at once. */
export function instructionMessage(instruction: string, title: string, handoff: string): string {
  return [instruction.trim(), "", `Handoff from side chat "${title}":`, "", handoff].join("\n");
}
