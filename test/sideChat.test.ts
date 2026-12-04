import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { DEFAULT_REVIEW_EFFORT } from "../src/reviewConfig.ts";
import { SideChat } from "../src/sideChat.ts";

function model(id: string, reasoning: boolean): Model<Api> {
  return { provider: "acme", id, reasoning } as unknown as Model<Api>;
}

function draftSideChat(authorized: (model: Model<Api>) => boolean): SideChat {
  return new SideChat({
    fork: { leafId: null, inherited: [] },
    main: {
      cwd: "/work",
      sessionFile: undefined,
      modelRegistry: { hasConfiguredAuth: authorized } as unknown as ModelRegistry,
      branch: () => [],
      isIdle: () => true,
      systemPrompt: () => "",
    },
    model: model("start", true),
    thinkingLevel: "high",
    hooks: { fileChanged: () => {}, runChangedFiles: () => {} },
  });
}

test("a draft side chat takes a new model and keeps its thinking level where it can", async () => {
  const sideChat = draftSideChat(() => true);
  await sideChat.setModel(model("plain", false));
  assert.equal(sideChat.model?.id, "plain");
  assert.equal(sideChat.thinkingLevel, "off");
  await sideChat.setModel(model("thinker", true));
  assert.equal(sideChat.thinkingLevel, "off");
  assert.equal(sideChat.cycleThinkingLevel(), "minimal");
  assert.equal(sideChat.thinkingLevel, "minimal");
});

test("a model without a key or login is refused, and the old model stays", async () => {
  const sideChat = draftSideChat((candidate) => candidate.id !== "locked");
  await assert.rejects(sideChat.setModel(model("locked", true)), /No API key or login for acme\/locked\./);
  assert.equal(sideChat.model?.id, "start");
  assert.equal(sideChat.thinkingLevel, "high");
});

test("a draft side chat starts empty and defaults reviewer to its own model and default effort", () => {
  const sideChat = draftSideChat(() => true);
  assert.equal(sideChat.state, "draft");
  assert.equal(sideChat.hasMessages, false);
  assert.equal(sideChat.reviewer.model?.id, "start");
  assert.equal(sideChat.reviewer.effort, DEFAULT_REVIEW_EFFORT);
  assert.equal(sideChat.reviewer.custom, false);
  assert.equal(sideChat.reviewer.unavailable, undefined);
});

test("the reviewer clamps its effort, and says when the chosen model stands down", () => {
  const sideChat = new SideChat({
    fork: { leafId: null, inherited: [] },
    main: {
      cwd: "/work",
      sessionFile: undefined,
      modelRegistry: { hasConfiguredAuth: () => true } as unknown as ModelRegistry,
      branch: () => [],
      isIdle: () => true,
      systemPrompt: () => "",
    },
    model: model("plain", false),
    thinkingLevel: "off",
    hooks: { fileChanged: () => {}, runChangedFiles: () => {} },
    review: {
      config: () => ({ model: { provider: "acme", id: "guard" }, effort: "high" }),
      resolve: (sideChatModel) => ({ model: sideChatModel, unavailable: "acme/guard" }),
    },
  });
  assert.deepEqual(
    { ...sideChat.reviewer, model: sideChat.reviewer.model?.id },
    { model: "plain", unavailable: "acme/guard", effort: "off", custom: true },
  );
});

test("a side chat that failed to start tries again with the next message", async () => {
  const failures = ["first failure", "second failure"];
  const sideChat = new SideChat({
    fork: { leafId: null, inherited: [] },
    main: {
      cwd: "/work",
      sessionFile: undefined,
      modelRegistry: { hasConfiguredAuth: () => true } as unknown as ModelRegistry,
      branch: () => [],
      isIdle: () => true,
      systemPrompt: () => {
        throw new Error(failures.shift() ?? "no more failures");
      },
    },
    model: model("start", true),
    thinkingLevel: "low",
    hooks: { fileChanged: () => {}, runChangedFiles: () => {} },
  });
  const settled = () =>
    new Promise<void>((resolve) => {
      const stop = sideChat.onChange(() => {
        if (!sideChat.busy) {
          stop();
          resolve();
        }
      });
    });
  let done = settled();
  assert.equal(await sideChat.send("one"), "sent");
  await done;
  assert.equal(sideChat.error, "first failure");
  done = settled();
  assert.equal(await sideChat.send("two"), "sent");
  await done;
  assert.equal(sideChat.error, "second failure");
});
