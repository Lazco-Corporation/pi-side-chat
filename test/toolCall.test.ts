import assert from "node:assert/strict";
import { test } from "node:test";
import { describeToolCall, toolCallPath } from "../src/toolCall.ts";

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
