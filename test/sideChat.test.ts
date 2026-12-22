import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { HandoffRequest, HandoffResult } from "../src/handoff.ts";
import { DEFAULT_REVIEW_EFFORT } from "../src/reviewConfig.ts";
import { type MainThread, SideChat } from "../src/sideChat.ts";
import { readSideChatFile } from "../src/store.ts";
import { assistant, text, user } from "./helpers.ts";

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
      branchTo: () => [],
      isIdle: () => true,
      mcpSource: () => undefined,
      isProjectTrusted: () => true,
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
  assert.deepEqual(sideChat.queuedMessages, []);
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
      branchTo: () => [],
      isIdle: () => true,
      mcpSource: () => undefined,
      isProjectTrusted: () => true,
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
      branchTo: () => [],
      isIdle: () => true,
      mcpSource: () => undefined,
      isProjectTrusted: () => true,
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

test("the handoff note uses the side chat's model, shows while it is written, and runs once at a time", async () => {
  const requests: HandoffRequest[] = [];
  let finish: (result: HandoffResult) => void = () => {};
  const sideChat = new SideChat({
    fork: { leafId: null, inherited: [] },
    main: {
      cwd: "/work",
      sessionFile: undefined,
      modelRegistry: { hasConfiguredAuth: () => true } as unknown as ModelRegistry,
      branch: () => [],
      branchTo: () => [],
      isIdle: () => true,
      mcpSource: () => undefined,
      isProjectTrusted: () => true,
      systemPrompt: () => "",
    },
    model: model("start", true),
    thinkingLevel: "high",
    hooks: { fileChanged: () => {}, runChangedFiles: () => {} },
    handoffCall: (request) => {
      requests.push(request);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const first = sideChat.writeHandoff("Fix it.");
  assert.equal(sideChat.writingHandoff, true);
  assert.equal(sideChat.state, "handoff");
  assert.equal(await sideChat.send("One more question."), "handoff");
  assert.equal(sideChat.busy, false);
  assert.deepEqual(await sideChat.writeHandoff(""), { ok: false, aborted: false, error: "The handoff note is being written." });
  finish({ ok: true, note: "- Findings: x" });
  assert.deepEqual(await first, { ok: true, note: "- Findings: x" });
  assert.equal(sideChat.writingHandoff, false);
  assert.equal(sideChat.state, "draft");
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.model.id, "start");
  assert.equal(requests[0]?.instruction, "Fix it.");

  const stopped = sideChat.writeHandoff("");
  assert.equal(requests[1]?.instruction, undefined);
  sideChat.stopHandoff();
  assert.equal(requests[1]?.signal?.aborted, true);
  finish({ ok: false, aborted: true, error: "Cancelled." });
  assert.equal((await stopped).ok, false);
});

/** A main thread whose system prompt fails, so a run stops right after the side chat session is built. */
function failingMain(inherited: SessionEntry[], branchTo: (leafId: string) => SessionEntry[]): MainThread {
  return {
    cwd: "/work",
    sessionFile: "/work/main.jsonl",
    modelRegistry: { hasConfiguredAuth: () => true } as unknown as ModelRegistry,
    branch: () => inherited,
    branchTo,
    isIdle: () => true,
    mcpSource: () => undefined,
    isProjectTrusted: () => true,
    systemPrompt: () => {
      throw new Error("stop here");
    },
  };
}

async function sendAndSettle(sideChat: SideChat, message: string): Promise<void> {
  const settled = new Promise<void>((resolve) => {
    const stop = sideChat.onChange(() => {
      if (!sideChat.busy) {
        stop();
        resolve();
      }
    });
  });
  assert.equal(await sideChat.send(message), "sent");
  await settled;
}

test("a saved side chat writes no inherited entry, and a restored one reads the main entries up to its fork point", async () => {
  const storeDir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const first = user("main question");
  const second = assistant([text("main answer")]);
  (second as { parentId: string | null }).parentId = first.id;
  const inherited = [first, second];
  const hooks = { fileChanged: () => {}, runChangedFiles: () => {} };

  const sideChat = new SideChat({
    fork: { leafId: second.id, inherited },
    storeDir,
    main: failingMain(inherited, () => []),
    model: model("start", true),
    thinkingLevel: "high",
    hooks,
  });
  await sendAndSettle(sideChat, "side question");
  assert.equal(sideChat.error, "stop here");
  assert.ok(sideChat.path);
  const fileText = readFileSync(sideChat.path, "utf8");
  assert.equal(fileText.includes("main answer"), false);

  const stored = readSideChatFile(sideChat.path);
  assert.ok(stored);
  const asked: string[] = [];
  const restored = new SideChat({
    fork: { leafId: stored.marker.forkLeafId, inherited: [] },
    stored,
    main: failingMain(inherited, (leafId) => {
      asked.push(leafId);
      return inherited;
    }),
    model: model("start", true),
    thinkingLevel: "high",
    hooks,
  });
  assert.equal(restored.state, "idle");
  assert.equal(restored.title, "side question");
  restored.recordBringBack("Brought back.");
  assert.deepEqual(
    restored.ownEntries().map((entry) => entry.type),
    ["session_info", "model_change", "thinking_level_change", "custom"],
  );
  await sendAndSettle(restored, "second question");
  assert.deepEqual(asked, [second.id]);
  assert.equal(readFileSync(sideChat.path, "utf8").includes("main answer"), false);
  assert.equal(readFileSync(sideChat.path, "utf8").includes("Brought back."), true);
});

test("a restored side chat whose fork point is gone from the main session says so", async () => {
  const storeDir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const first = user("main question");
  const hooks = { fileChanged: () => {}, runChangedFiles: () => {} };
  const sideChat = new SideChat({
    fork: { leafId: first.id, inherited: [first] },
    storeDir,
    main: failingMain([first], () => []),
    model: model("start", true),
    thinkingLevel: "high",
    hooks,
  });
  await sendAndSettle(sideChat, "side question");
  assert.ok(sideChat.path);
  const stored = readSideChatFile(sideChat.path);
  assert.ok(stored);
  const restored = new SideChat({
    fork: { leafId: stored.marker.forkLeafId, inherited: [] },
    stored,
    main: failingMain([], () => []),
    model: model("start", true),
    thinkingLevel: "high",
    hooks,
  });
  await sendAndSettle(restored, "second question");
  assert.equal(restored.error, "The main session no longer holds the point where this side chat started.");
});
