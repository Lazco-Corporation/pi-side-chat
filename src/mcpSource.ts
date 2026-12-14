import { isAbsolute } from "node:path";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";

/**
 * Where the main session's MCP support comes from, so that a side chat loads the same one.
 *
 * Pi's own rule decides it: the extension that registers `/mcp` owns MCP. That is pi's built-in MCP
 * extension, or an extension that replaces it, such as `pi-mcp-adapter`.
 */

export type McpSource = { kind: "builtin" } | { kind: "extension"; path: string };

export const MCP_COMMAND_NAME = "mcp";

/**
 * The MCP support of a session with these commands. Undefined when MCP is off, or when an inline
 * extension of an SDK host owns it, because a side chat can load only an extension file.
 */
export function mcpSourceOf(commands: readonly Pick<SlashCommandInfo, "name" | "source" | "sourceInfo">[]): McpSource | undefined {
  const command = commands.find((candidate) => candidate.name === MCP_COMMAND_NAME && candidate.source === "extension");
  if (!command) return undefined;
  if (command.sourceInfo.source === "builtin") return { kind: "builtin" };
  return isAbsolute(command.sourceInfo.path) ? { kind: "extension", path: command.sourceInfo.path } : undefined;
}
