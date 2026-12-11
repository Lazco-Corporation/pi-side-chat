import assert from "node:assert/strict";
import { test } from "node:test";
import { formatReviewBlockedReason } from "../src/reviewer.ts";
import { titleFromQuestion } from "../src/sideChat.ts";
import { lastAssistantText, transcriptFromEntries } from "../src/transcript.ts";
import { assistant, customEntry, text, toolCall, toolResult, user } from "./helpers.ts";

test("the transcript shows the questions, the replies, and each call with its outcome", () => {
  const entries = [
    user("Check the build"),
    customEntry("side-chat-context"),
    assistant([
      text("Looking."),
      toolCall("1", "bash", { command: "make" }),
      toolCall("3", "bash", { command: "git push --force" }),
    ]),
    toolResult("1", "make: *** error", true),
    toolResult("3", formatReviewBlockedReason("Unrequested force push."), true),
    assistant([text("The build fails.")]),
  ];
  const items = transcriptFromEntries(entries, false);
  assert.deepEqual(
    items.map((item) => (item.kind === "tool" ? `${item.kind}:${item.toolName}:${item.status}` : item.kind)),
    ["user", "assistant", "tool:bash:error", "tool:bash:blocked", "assistant"],
  );
  const failed = items[2];
  assert.equal(failed?.kind === "tool" ? failed.error : undefined, "make: *** error");
  const blocked = items[3];
  assert.equal(blocked?.kind === "tool" ? blocked.error : undefined, "Unrequested force push.");
  assert.equal(lastAssistantText(items), "The build fails.");
});

test("a call without a result runs while the side chat runs, and is stopped after", () => {
  const entries = [user("go"), assistant([toolCall("1", "bash", { command: "sleep 9" })])];
  const running = transcriptFromEntries(entries, true)[1];
  const stopped = transcriptFromEntries(entries, false)[1];
  assert.equal(running?.kind === "tool" ? running.status : undefined, "running");
  assert.equal(stopped?.kind === "tool" ? stopped.status : undefined, "interrupted");
});

test("a failed or stopped reply shows why", () => {
  const items = transcriptFromEntries(
    [assistant([], { stopReason: "error", errorMessage: "rate limited" }), assistant([text("part")], { stopReason: "aborted" })],
    false,
  );
  assert.deepEqual(
    items.map((item) => item.kind),
    ["error", "assistant", "stopped"],
  );
  assert.equal(items[0]?.kind === "error" ? items[0].text : undefined, "rate limited");
});

test("a bring back shows as one hint line", () => {
  const items = transcriptFromEntries(
    [user("Check"), assistant([text("Done.")]), customEntry("side-chat-brought-back", { text: "Brought back to the main thread." })],
    false,
  );
  assert.deepEqual(
    items.map((item) => item.kind),
    ["user", "assistant", "note"],
  );
  assert.equal(items[2]?.kind === "note" ? items[2].text : undefined, "Brought back to the main thread.");
});

test("the title is the first line of the first question, cut short", () => {
  assert.equal(titleFromQuestion("  What is\nthis?"), "What is");
  assert.equal(titleFromQuestion(""), "Side chat");
  const long = titleFromQuestion("a".repeat(100));
  assert.equal(long.length, 60);
  assert.ok(long.endsWith("…"));
});
