import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { extractReviewBlockedReason, type ReviewDecision, type ReviewRequest } from "../src/reviewer.ts";
import { type ActiveReview, gateToolCall, type ReviewerChoice, type ToolGateDeps } from "../src/toolGate.ts";

const guard = { provider: "acme", id: "guard", reasoning: true } as unknown as Model<Api>;

interface Harness {
  deps: ToolGateDeps;
  requests: ReviewRequest[];
  shown: ActiveReview[];
  ended: number;
}

function harness(options: {
  decide?: (request: ReviewRequest) => Promise<ReviewDecision>;
  reviewer?: ReviewerChoice | undefined;
  closed?: boolean;
}): Harness {
  const state: Harness = { deps: undefined as unknown as ToolGateDeps, requests: [], shown: [], ended: 0 };
  state.deps = {
    cwd: "/work",
    modelRegistry: {} as ModelRegistry,
    isClosed: () => options.closed ?? false,
    reviewer: () => ("reviewer" in options ? options.reviewer : { model: guard, effort: "low" }),
    userMessages: () => ["Stash my changes."],
    mainThreadState: () => "The main thread is running now.",
    review: async (request) => {
      state.requests.push(request);
      return (options.decide ?? (async () => ({ allowed: true, reason: "Requested." })))(request);
    },
    startReview: (review) => {
      state.shown.push(review);
      return () => {
        state.ended++;
      };
    },
  };
  return state;
}

function reasonOf(result: Awaited<ReturnType<typeof gateToolCall>>): string | undefined {
  return result ? extractReviewBlockedReason(result.reason) : undefined;
}

test("a call that matches no rule runs without a review", async () => {
  const state = harness({});
  assert.equal(await gateToolCall("bash", { command: "git status" }, state.deps), undefined);
  assert.equal(await gateToolCall("write", { path: "src/a.ts" }, state.deps), undefined);
  assert.equal(state.requests.length, 0);
});

test("an allowed high-risk call runs, and the review shows while it works", async () => {
  const state = harness({});
  assert.equal(await gateToolCall("bash", { command: "git stash" }, state.deps), undefined);
  const request = state.requests[0];
  assert.equal(request?.model, guard);
  assert.equal(request?.effort, "low");
  assert.deepEqual(request?.userMessages, ["Stash my changes."]);
  assert.equal(request?.mainThreadState, "The main thread is running now.");
  assert.deepEqual(request?.risks.map((risk) => risk.ruleId), ["git-working-tree"]);
  assert.deepEqual(state.shown.map((review) => [review.toolName, review.summary, review.riskLabels]), [
    ["bash", "git stash", ["git working tree change"]],
  ]);
  assert.equal(state.ended, 1);
});

test("a denied call is blocked with the reviewer's reason", async () => {
  const state = harness({ decide: async () => ({ allowed: false, reason: "The main thread is editing." }) });
  const result = await gateToolCall("bash", { command: "git stash" }, state.deps);
  assert.equal(reasonOf(result), "The main thread is editing.");
  assert.equal(state.ended, 1);
});

test("a stand-in reviewer names itself and the model it stands in for", async () => {
  const state = harness({
    reviewer: { model: guard, effort: "low", unavailable: "acme/strict" },
    decide: async () => ({ allowed: false, reason: "No." }),
  });
  const result = await gateToolCall("bash", { command: "rm x" }, state.deps);
  assert.equal(reasonOf(result), "No. (Reviewed by acme/guard, because acme/strict has no key or login.)");
});

test("no reviewer model, a closed side chat, or a failing review blocks the call", async () => {
  assert.match(reasonOf(await gateToolCall("bash", { command: "rm x" }, harness({ reviewer: undefined }).deps)) ?? "", /No reviewer model/);
  assert.equal(reasonOf(await gateToolCall("bash", { command: "rm x" }, harness({ closed: true }).deps)), "The side chat was closed.");
  const failing = harness({
    decide: async () => {
      throw new Error("socket hang up");
    },
  });
  assert.equal(reasonOf(await gateToolCall("bash", { command: "rm x" }, failing.deps)), "Reviewer call failed: socket hang up");
  assert.equal(failing.ended, 1);
});

test("stopping the side chat aborts the review and blocks the call", async () => {
  const state = harness({
    decide: (request) =>
      new Promise((resolve) => {
        request.signal?.addEventListener("abort", () => resolve({ allowed: false, reason: "Review cancelled." }));
      }),
  });
  const pending = gateToolCall("bash", { command: "rm x" }, state.deps);
  await new Promise((resolve) => setImmediate(resolve));
  state.shown[0]?.abort.abort();
  assert.equal(reasonOf(await pending), "Review cancelled.");
  assert.equal(state.ended, 1);
});

test("an MCP tool call always goes to the reviewer", async () => {
  const state = harness({ decide: async () => ({ allowed: false, reason: "Not asked for." }) });
  const result = await gateToolCall("Web_search", { query: "pi" }, state.deps);
  assert.equal(reasonOf(result), "Not asked for.");
  assert.equal(state.requests[0]?.toolName, "Web_search");
  assert.deepEqual(state.requests[0]?.risks.map((risk) => risk.ruleId), ["mcp-tool"]);
  assert.equal(state.shown[0]?.summary, '{"query":"pi"}');
  assert.deepEqual(state.shown[0]?.riskLabels, ["MCP tool call"]);
});
