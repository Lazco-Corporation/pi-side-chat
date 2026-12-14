import assert from "node:assert/strict";
import { test } from "node:test";
import { mcpSourceOf } from "../src/mcpSource.ts";

type Command = Parameters<typeof mcpSourceOf>[0][number];

function command(name: string, source: Command["source"], path: string, sourceName = "npm:pkg"): Command {
  return { name, source, sourceInfo: { path, source: sourceName, scope: "user", origin: "package" } };
}

test("pi's built-in MCP is named as built-in", () => {
  assert.deepEqual(mcpSourceOf([command("mcp", "extension", "builtin:mcp", "builtin")]), { kind: "builtin" });
});

test("an extension that registers /mcp is named by its file", () => {
  const path = "/home/me/.pi/agent/npm/node_modules/pi-mcp-adapter/index.ts";
  assert.deepEqual(mcpSourceOf([command("side", "extension", "/x/index.ts"), command("mcp", "extension", path)]), { kind: "extension", path });
});

test("no /mcp, a prompt named mcp, or an inline extension leaves MCP out", () => {
  assert.equal(mcpSourceOf([]), undefined);
  assert.equal(mcpSourceOf([command("mcp", "prompt", "/home/me/.pi/agent/prompts/mcp.md")]), undefined);
  assert.equal(mcpSourceOf([command("mcp", "extension", "<inline:mcp>", "inline")]), undefined);
});
