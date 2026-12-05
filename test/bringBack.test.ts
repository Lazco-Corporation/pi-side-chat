import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BRING_BACK_ITEM_MAX_CHARS,
  BRING_BACK_MAX_CHARS,
  bringBackBlockedReason,
  hasFinishedReply,
  instructionMessage,
  renderSideChatDelta,
  waitingNote,
} from "../src/bringBack.ts";
import { assistant, customEntry, text, toolCall, toolResult, user } from "./helpers.ts";

const ready = {
  sideChatId: "s1",
  hasInstruction: false,
  mainIsIdle: true,
  mainHasQueuedMessages: false,
  sideChatBusy: false,
  hasFinishedReply: true,
  writingHandoff: false,
  pending: undefined,
};

test("Bring back is available when both threads are idle and the side chat has a finished reply", () => {
  assert.equal(bringBackBlockedReason(ready), null);
});

test("Bring back says why it is not available", () => {
  const running = "The main thread is running. Type an instruction, then press Ctrl+B to send it now.";
  assert.equal(bringBackBlockedReason({ ...ready, mainIsIdle: false }), running);
  assert.equal(bringBackBlockedReason({ ...ready, mainHasQueuedMessages: true }), running);
  assert.equal(bringBackBlockedReason({ ...ready, sideChatBusy: true }), "Available when the side chat is idle.");
  assert.equal(bringBackBlockedReason({ ...ready, hasFinishedReply: false }), "Available after a finished reply.");
  assert.match(bringBackBlockedReason({ ...ready, writingHandoff: true }) ?? "", /^The handoff note is being written\./);
});

test("with an instruction, Bring back works while the main thread runs or another note waits", () => {
  const pending = { sideChatId: "s2", title: "Other", text: "" };
  assert.equal(bringBackBlockedReason({ ...ready, hasInstruction: true, mainIsIdle: false, mainHasQueuedMessages: true, pending }), null);
  assert.equal(bringBackBlockedReason({ ...ready, hasInstruction: true, hasFinishedReply: false }), "Available after a finished reply.");
});

test("only one note waits to go back, and the same side chat may replace its note", () => {
  const pending = { sideChatId: "s2", title: "Other", text: "" };
  assert.match(bringBackBlockedReason({ ...ready, pending }) ?? "", /^Side chat "Other" already waits to go back\./);
  assert.equal(bringBackBlockedReason({ ...ready, pending: { ...pending, sideChatId: "s1" } }), null);
});

test("the waiting note and the instruction message carry the handoff", () => {
  assert.equal(
    waitingNote("Parser", "- Findings: x"),
    'Handoff from side chat "Parser".\nThe user talked with a side chat beside the main thread. Use what is relevant to the next message.\n\n- Findings: x',
  );
  assert.equal(instructionMessage("  Fix it.  ", "Parser", "- Findings: x"), 'Fix it.\n\nHandoff from side chat "Parser":\n\n- Findings: x');
});

test("a finished reply is a newest assistant message that stopped normally", () => {
  assert.equal(hasFinishedReply([user("q"), assistant([text("a")])]), true);
  assert.equal(hasFinishedReply([user("q"), assistant([text("a")], { stopReason: "aborted" })]), false);
  assert.equal(hasFinishedReply([user("q")]), false);
  assert.equal(hasFinishedReply([assistant([text("a")]), user("q"), customEntry("x")]), true);
});

test("the handoff input holds the questions and replies in full, and the calls as one line", () => {
  const delta = renderSideChatDelta([
    user("Why does it fail?"),
    assistant([text("Line one\nLine two"), toolCall("1", "bash", { command: "npm test" }), toolCall("2", "edit", { path: "a.ts" })]),
    toolResult("1", "fail"),
  ]);
  assert.equal(
    delta,
    ["- User: Why does it fail?", "- Assistant: Line one", "  Line two", "- Command: npm test", "- File change: a.ts"].join("\n"),
  );
});

test("the handoff input cuts long messages and keeps the newest part under its cap", () => {
  const entries = Array.from({ length: 20 }, (_, index) => user(`${index} ${"x".repeat(BRING_BACK_ITEM_MAX_CHARS)}`));
  const delta = renderSideChatDelta(entries);
  assert.ok(delta.length <= BRING_BACK_MAX_CHARS, `${delta.length}`);
  assert.match(delta, /^- Earlier items truncated\./);
  assert.match(delta, /- User: 19 x/);
  assert.doesNotMatch(delta, /- User: 0 x/);
});
