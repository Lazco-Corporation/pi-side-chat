import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import {
  buildReviewPrompt,
  extractReviewBlockedReason,
  formatReviewBlockedReason,
  parseReviewResponse,
  reviewHighRiskCall,
  truncateMiddle,
} from "../src/reviewer.ts";

function fakeModel(reasoning: boolean): Model<Api> {
  return { provider: "acme", id: "guard", reasoning } as unknown as Model<Api>;
}

test("parseReviewResponse parses plain, fenced, and embedded JSON decisions", () => {
  assert.deepEqual(parseReviewResponse('{"decision":"allow","reason":"Safe grep."}'), {
    allowed: true,
    reason: "Safe grep.",
  });
  assert.deepEqual(parseReviewResponse('```json\n{"decision":"deny","reason":"Deletes repo."}\n```'), {
    allowed: false,
    reason: "Deletes repo.",
  });
  assert.deepEqual(parseReviewResponse('Result: {"decision":"allow","reason":"Requested."}'), {
    allowed: true,
    reason: "Requested.",
  });
});

test("parseReviewResponse fails closed on empty or unparseable output", () => {
  assert.equal(parseReviewResponse("").allowed, false);
  assert.equal(parseReviewResponse("looks fine to me").allowed, false);
  assert.equal(parseReviewResponse('{"decision":"maybe","reason":"hmm"}').allowed, false);
});

test("formatReviewBlockedReason and extractReviewBlockedReason round-trip", () => {
  const formatted = formatReviewBlockedReason("Unrequested git push.");
  assert.equal(extractReviewBlockedReason(formatted), "Unrequested git push.");
  assert.equal(extractReviewBlockedReason("Some other error"), undefined);
});

test("buildReviewPrompt includes the main thread, the user messages, the command, and the rules", () => {
  const prompt = buildReviewPrompt({
    cwd: "/work/app",
    toolName: "bash",
    input: { command: "rm -rf dist" },
    risks: [{ ruleId: "delete-files", label: "delete files", reason: "Deletes files." }],
    userMessages: ["", "Why does the build fail?", "Delete dist please."],
    mainThreadState: "The main thread is running now.",
  });
  assert.match(prompt, /\/work\/app/);
  assert.match(prompt, /Main thread:\nThe main thread is running now\./);
  assert.match(prompt, /User message 1:\nWhy does the build fail\?\n\nUser message 2:\nDelete dist please\./);
  assert.match(prompt, /Tool arguments:\nrm -rf dist\n/);
  assert.match(prompt, /\[delete-files\]/);
});

test("a long argument keeps its start and its end, and the prompt says the middle is gone", () => {
  assert.deepEqual(truncateMiddle("abcdef", 2, 2), { text: "ab\n[… 2 characters omitted …]\nef", truncated: true });
  assert.deepEqual(truncateMiddle("abcd", 2, 2), { text: "abcd", truncated: false });
  const command = `echo ${"x".repeat(5_000)} && rm -rf src`;
  const prompt = buildReviewPrompt({
    cwd: "/w",
    toolName: "bash",
    input: { command },
    risks: [],
    userMessages: [],
    mainThreadState: "",
  });
  assert.match(prompt, /Tool arguments \(the middle is omitted\):/);
  assert.match(prompt, /rm -rf src/);
  assert.match(prompt, /\(No user message recorded\)/);
});

test("reviewHighRiskCall passes clamped effort and handles allow, error, and abort", async () => {
  let seenOptions: Record<string, unknown> | undefined;
  const registry = {
    streamSimple: (_model: Model<Api>, _context: unknown, options?: Record<string, unknown>) => {
      seenOptions = options;
      return {
        result: async () => ({
          stopReason: "stop",
          content: [{ type: "text", text: '{"decision":"allow","reason":"Bounded cleanup."}' }],
        }),
      };
    },
  } as unknown as ModelRegistry;

  const allowed = await reviewHighRiskCall({
    modelRegistry: registry,
    model: fakeModel(true),
    effort: "low",
    cwd: "/work",
    toolName: "bash",
    input: { command: "rm -rf .cache" },
    risks: [{ ruleId: "delete-files", label: "delete files", reason: "Deletes." }],
    userMessages: ["Remove .cache."],
    mainThreadState: "The main thread is idle now.",
  });
  assert.deepEqual(allowed, { allowed: true, reason: "Bounded cleanup." });
  assert.equal(seenOptions?.reasoning, "low");

  // Non-reasoning model clamps effort to off (omits reasoning option).
  await reviewHighRiskCall({
    modelRegistry: registry,
    model: fakeModel(false),
    effort: "high",
    cwd: "/work",
    toolName: "bash",
    input: { command: "rm -rf .cache" },
    risks: [{ ruleId: "delete-files", label: "delete files", reason: "Deletes." }],
    userMessages: ["Remove .cache."],
    mainThreadState: "The main thread is idle now.",
  });
  assert.equal(seenOptions?.reasoning, undefined);

  // Provider error fails closed.
  const errorRegistry = {
    streamSimple: () => ({
      result: async () => ({ stopReason: "error", errorMessage: "rate limited", content: [] }),
    }),
  } as unknown as ModelRegistry;
  const errored = await reviewHighRiskCall({
    modelRegistry: errorRegistry,
    model: fakeModel(true),
    effort: "low",
    cwd: "/work",
    toolName: "bash",
    input: { command: "rm -rf /" },
    risks: [{ ruleId: "delete-files", label: "delete files", reason: "Deletes root." }],
    userMessages: ["Check status."],
    mainThreadState: "The main thread is idle now.",
  });
  assert.equal(errored.allowed, false);
  assert.match(errored.reason, /rate limited/);

  // Pre-aborted signal fails closed immediately.
  const controller = new AbortController();
  controller.abort();
  const aborted = await reviewHighRiskCall({
    modelRegistry: registry,
    model: fakeModel(true),
    effort: "low",
    cwd: "/work",
    toolName: "bash",
    input: { command: "rm -rf /" },
    risks: [{ ruleId: "delete-files", label: "delete files", reason: "Deletes root." }],
    userMessages: ["Check status."],
    mainThreadState: "The main thread is idle now.",
    signal: controller.signal,
  });
  assert.deepEqual(aborted, { allowed: false, reason: "Review cancelled." });
});
