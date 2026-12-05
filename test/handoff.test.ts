import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { buildHandoffPrompt, HANDOFF_MAX_CHARS, writeHandoff } from "../src/handoff.ts";

const model = { provider: "acme", id: "writer", reasoning: true } as unknown as Model<Api>;

function registryReplying(reply: { stopReason: string; text?: string; errorMessage?: string }, seen?: { options?: Record<string, unknown>; prompt?: string }): ModelRegistry {
  return {
    streamSimple: (_model: Model<Api>, context: { messages: { content: string }[] }, options?: Record<string, unknown>) => {
      if (seen) {
        seen.options = options;
        seen.prompt = context.messages[0]?.content;
      }
      return {
        result: async () => ({
          stopReason: reply.stopReason,
          errorMessage: reply.errorMessage,
          content: reply.text === undefined ? [] : [{ type: "text", text: reply.text }],
        }),
      };
    },
  } as unknown as ModelRegistry;
}

test("the prompt focuses on the instruction when there is one", () => {
  const withInstruction = buildHandoffPrompt({ title: "Parser", delta: "- User: Why?", instruction: "Fix the parser." });
  assert.match(withInstruction, /Side chat title: Parser/);
  assert.match(withInstruction, /focus the note on it:\nFix the parser\./);
  assert.match(withInstruction, /Side chat:\n- User: Why\?/);
  assert.match(buildHandoffPrompt({ title: "Parser", delta: "" }), /waits for the user's next message/);
});

test("the note is the model's text at low effort, trimmed and capped", async () => {
  const seen: { options?: Record<string, unknown>; prompt?: string } = {};
  const result = await writeHandoff({
    modelRegistry: registryReplying({ stopReason: "stop", text: "  - Findings: the parser drops tabs.  " }, seen),
    model,
    title: "Parser",
    delta: "- User: Why?",
  });
  assert.deepEqual(result, { ok: true, note: "- Findings: the parser drops tabs." });
  assert.equal(seen.options?.reasoning, "low");
  assert.match(seen.prompt ?? "", /- User: Why\?/);

  const long = await writeHandoff({ modelRegistry: registryReplying({ stopReason: "stop", text: "x".repeat(HANDOFF_MAX_CHARS + 10) }), model, title: "T", delta: "" });
  assert.equal(long.ok && long.note.length, HANDOFF_MAX_CHARS);
});

test("an empty reply, a model error, or an abort is not a note", async () => {
  assert.deepEqual(await writeHandoff({ modelRegistry: registryReplying({ stopReason: "stop", text: " " }), model, title: "T", delta: "" }), {
    ok: false,
    aborted: false,
    error: "The model wrote an empty note.",
  });
  assert.deepEqual(
    await writeHandoff({ modelRegistry: registryReplying({ stopReason: "error", errorMessage: "rate limited" }), model, title: "T", delta: "" }),
    { ok: false, aborted: false, error: "rate limited" },
  );
  const controller = new AbortController();
  controller.abort();
  const aborted = await writeHandoff({ modelRegistry: registryReplying({ stopReason: "stop", text: "x" }), model, title: "T", delta: "", signal: controller.signal });
  assert.equal(!aborted.ok && aborted.aborted, true);
});
