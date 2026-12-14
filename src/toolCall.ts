import { compactText, MAIN_THREAD_READ_TOOL_NAME } from "./context.ts";

/** Which tools a side chat owns, what a tool call names: its file, and a one-line summary for the overlay. */

/** The built-in tools of a side chat. */
export const BUILTIN_TOOL_NAMES = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;

const SIDE_CHAT_TOOL_NAMES: ReadonlySet<string> = new Set([...BUILTIN_TOOL_NAMES, MAIN_THREAD_READ_TOOL_NAME]);

/** True for the side chat's own tools. Every other tool comes from the MCP extension that the side chat loads. */
export function isSideChatTool(toolName: string): boolean {
  return SIDE_CHAT_TOOL_NAMES.has(toolName);
}

/** `edit` and `write` name the file as `path`; Pi-Bolt's replacements of these tools also accept `file_path`. */
export function toolCallPath(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as Record<string, unknown>;
  for (const key of ["path", "file_path"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

const SUMMARY_MAX_CHARS = 300;

/**
 * One-line summary of a tool call: the command for `bash`, the file path for file tools, and the
 * arguments as JSON for an MCP tool, whose arguments have no common shape.
 */
export function describeToolCall(toolName: string, input: unknown): string {
  if (toolName === "bash" && typeof input === "object" && input !== null) {
    const command = (input as Record<string, unknown>).command;
    if (typeof command === "string") return compactText(command, SUMMARY_MAX_CHARS);
  }
  if (isSideChatTool(toolName)) return toolCallPath(input) ?? "";
  return argumentsSummary(input);
}

function argumentsSummary(input: unknown): string {
  if (input === undefined || input === null) return "";
  if (typeof input === "object" && Object.keys(input).length === 0) return "";
  try {
    return compactText(JSON.stringify(input) ?? "", SUMMARY_MAX_CHARS);
  } catch {
    return "";
  }
}
