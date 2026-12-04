import { compactText } from "./context.ts";

/** What a tool call names: its file, and a one-line summary for the overlay. */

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

/** One-line summary of a tool call: the command for `bash`, or the file path for file tools. */
export function describeToolCall(toolName: string, input: unknown): string {
  if (toolName === "bash" && typeof input === "object" && input !== null) {
    const command = (input as Record<string, unknown>).command;
    if (typeof command === "string") return compactText(command, 300);
  }
  return toolCallPath(input) ?? "";
}
