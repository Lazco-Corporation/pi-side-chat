import assert from "node:assert/strict";
import { test } from "node:test";
import { describeToolCall, isSideChatTool, toolCallPath } from "../src/toolCall.ts";

test("a call names its file as path or file_path", () => {
  assert.equal(toolCallPath({ path: "a.ts" }), "a.ts");
  assert.equal(toolCallPath({ file_path: "b.ts" }), "b.ts");
  assert.equal(toolCallPath({ path: "" }), undefined);
  assert.equal(toolCallPath(undefined), undefined);
});

test("describeToolCall shows the command or the file", () => {
  assert.equal(describeToolCall("bash", { command: "rm -rf build\n&& make" }), "rm -rf build && make");
  assert.equal(describeToolCall("write", { path: "src/a.ts", content: "x" }), "src/a.ts");
});

test("describeToolCall shows an MCP tool's arguments as JSON", () => {
  assert.equal(describeToolCall("Web_search", { query: "pi\ncoding agent" }), '{"query":"pi\\ncoding agent"}');
  assert.equal(describeToolCall("mcp__docs__search", {}), "");
  assert.equal(describeToolCall("mcp__docs__search", undefined), "");
  assert.equal(describeToolCall("Web_search", { query: "x".repeat(400) }).length, 300);
});

test("only the built-in tools and main_thread_read are the side chat's own", () => {
  for (const tool of ["read", "bash", "edit", "write", "grep", "find", "ls", "main_thread_read"]) assert.equal(isSideChatTool(tool), true);
  for (const tool of ["Web_search", "mcp", "codemode", "powershell"]) assert.equal(isSideChatTool(tool), false);
});
