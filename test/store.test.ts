import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  addInheritedEntries,
  deleteStoredSideChat,
  loadStoredSideChats,
  ORPHAN_GRACE_MS,
  openStoredSideChat,
  parentSessionOf,
  readSideChatFile,
  removeOrphans,
  SIDE_CHAT_ENTRY_TYPE,
  seedSideChatSession,
  sideChatPath,
  sideChatsDirFor,
} from "../src/store.ts";
import { assistant, text, user } from "./helpers.ts";

function inheritedEntries(): SessionEntry[] {
  const first = user("inherited question");
  const second = assistant([text("inherited answer")], { provider: "main-provider", model: "main-model" });
  (second as { parentId: string | null }).parentId = first.id;
  return [first, second];
}

function seed(dir: string, id: string, parentSession: string | undefined, title = "Parser", inherited = inheritedEntries()) {
  return seedSideChatSession({
    cwd: "/work",
    id,
    parentSession,
    inherited,
    marker: { id, title, forkLeafId: inherited.at(-1)?.id ?? null },
    model: { provider: "acme", id: "side-model" },
    thinkingLevel: "low",
    path: sideChatPath(dir, id),
  });
}

function fileTypes(path: string): string[] {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const entry = JSON.parse(line) as { type: string; customType?: string; message?: { role: string } };
      return entry.customType ?? entry.message?.role ?? entry.type;
    });
}

test("a new side chat shares the inherited entries in memory and writes only its own part", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const inherited = inheritedEntries();
  const manager = seed(dir, "chat-1", "/work/main.jsonl", "Parser", inherited);
  manager.appendMessage({ role: "user", content: "side question", timestamp: 1 });
  const path = join(dir, "chat-1.jsonl");

  assert.equal(manager.getEntry(inherited[1]!.id), inherited[1]);
  assert.equal(manager.getBranch().length, 7);
  assert.deepEqual(fileTypes(path), ["session", SIDE_CHAT_ENTRY_TYPE, "session_info", "model_change", "thinking_level_change", "user"]);
  assert.equal(parentSessionOf(path), "/work/main.jsonl");
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a side chat in memory only writes no file", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const manager = seedSideChatSession({
    cwd: "/work",
    id: "memory",
    parentSession: undefined,
    inherited: inheritedEntries(),
    marker: { id: "memory", title: "Memory", forkLeafId: null },
    model: undefined,
    thinkingLevel: undefined,
    path: undefined,
  });
  manager.appendMessage({ role: "user", content: "side question", timestamp: 1 });
  assert.equal(existsSync(dir), false);
});

test("a stored side chat reads back its own part, its model, and its thinking level", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const inherited = inheritedEntries();
  seed(dir, "chat-1", "/work/main.jsonl", "Parser", inherited).appendMessage({ role: "user", content: "side question", timestamp: 1 });

  const stored = readSideChatFile(join(dir, "chat-1.jsonl"));
  assert.ok(stored);
  assert.deepEqual(stored.marker, { id: "chat-1", title: "Parser", forkLeafId: inherited[1]!.id });
  assert.equal(stored.parentSession, "/work/main.jsonl");
  assert.equal(stored.entries[0]?.type, "custom");
  assert.equal(stored.entries.length, 5);
  assert.deepEqual(stored.model, { provider: "acme", modelId: "side-model" });
  assert.equal(stored.thinkingLevel, "low");
});

test("a stored side chat gets the inherited entries back and keeps writing only its own entries", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  const inherited = inheritedEntries();
  seed(dir, "chat-1", "/work/main.jsonl", "Parser", inherited).appendMessage({ role: "user", content: "side question", timestamp: 1 });
  const path = join(dir, "chat-1.jsonl");
  const stored = readSideChatFile(path);
  assert.ok(stored);
  const identity = { cwd: "/work", id: "chat-1", parentSession: "/work/main.jsonl" };

  const own = openStoredSideChat(identity, stored);
  assert.equal(own.getBranch().length, 5);
  own.appendCustomEntry("note", { text: "before start" });
  const full = addInheritedEntries(identity, inherited, own, path);
  full.appendMessage({ role: "user", content: "second question", timestamp: 2 });

  assert.equal(full.getBranch().length, 9);
  assert.equal(full.getBranch()[0], inherited[0]);
  assert.deepEqual(fileTypes(path).slice(-3), ["user", "note", "user"]);
});

test("an old side chat file with a copy of the inherited part keeps only its own part in memory", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  mkdirSync(dir, { recursive: true });
  const [first, second] = inheritedEntries();
  const marker = { type: "custom", id: "m1", parentId: second!.id, timestamp: "", customType: SIDE_CHAT_ENTRY_TYPE, data: { id: "old", title: "Old", forkLeafId: second!.id } };
  const question = { type: "message", id: "q1", parentId: "m1", timestamp: "", message: { role: "user", content: "side question" } };
  const lines = [{ type: "session", version: 3, id: "old", timestamp: "", cwd: "/work", parentSession: "/work/main.jsonl" }, first, second, marker, question];
  writeFileSync(join(dir, "old.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);

  const stored = readSideChatFile(join(dir, "old.jsonl"));
  assert.ok(stored);
  assert.deepEqual(
    stored.entries.map((entry) => entry.id),
    ["m1", "q1"],
  );
  assert.deepEqual(stored.model, { provider: "main-provider", modelId: "main-model" });
  assert.equal(stored.thinkingLevel, undefined);
});

test("side chats load oldest first, and files that are not side chats are skipped", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  seed(dir, "first", "/work/main.jsonl", "First");
  seed(dir, "second", "/work/main.jsonl", "Second");
  writeFileSync(join(dir, "notes.txt"), "x");
  writeFileSync(join(dir, "broken.jsonl"), "not json\n");
  writeFileSync(join(dir, "plain.jsonl"), `${JSON.stringify({ type: "session", id: "plain", timestamp: "", cwd: "/work" })}\n`);
  assert.deepEqual(
    loadStoredSideChats(dir).map((stored) => stored.marker.title),
    ["First", "Second"],
  );
  assert.deepEqual(loadStoredSideChats(join(dir, "missing")), []);
});

test("deleting the last side chat of a main session removes its folder", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "side-chat-")), "main-id");
  seed(dir, "only", "/work/main.jsonl");
  deleteStoredSideChat(join(dir, "only.jsonl"));
  assert.equal(existsSync(dir), false);
});

test("the header is read without the rest of the file, and a file without a short header names no main session", () => {
  const dir = mkdtempSync(join(tmpdir(), "side-chat-"));
  const header = JSON.stringify({ type: "session", id: "big", timestamp: "", cwd: "/work", parentSession: "/work/main.jsonl" });
  writeFileSync(join(dir, "big.jsonl"), `${header}\n${"x".repeat(200_000)}\n`);
  writeFileSync(join(dir, "no-newline.jsonl"), header);
  writeFileSync(join(dir, "long.jsonl"), `{"type":"session","pad":"${"x".repeat(100_000)}"}\n`);
  writeFileSync(join(dir, "empty.jsonl"), "");
  assert.equal(parentSessionOf(join(dir, "big.jsonl")), "/work/main.jsonl");
  assert.equal(parentSessionOf(join(dir, "no-newline.jsonl")), "/work/main.jsonl");
  assert.equal(parentSessionOf(join(dir, "long.jsonl")), undefined);
  assert.equal(parentSessionOf(join(dir, "empty.jsonl")), undefined);
});

test("orphans go once their main session file is gone for longer than the grace time", () => {
  const root = mkdtempSync(join(tmpdir(), "side-chat-root-"));
  const mainFile = join(root, "main.jsonl");
  writeFileSync(mainFile, "");
  const liveDir = sideChatsDirFor(root, "live");
  const goneDir = sideChatsDirFor(root, "gone");
  seed(liveDir, "kept", mainFile);
  seed(goneDir, "orphan", join(root, "deleted.jsonl"));
  seed(goneDir, "fresh-orphan", join(root, "not-written-yet.jsonl"));
  const old = (Date.now() - ORPHAN_GRACE_MS - 1_000) / 1_000;
  utimesSync(join(goneDir, "orphan.jsonl"), old, old);
  mkdirSync(join(root, "side-chats", "empty"));

  const removed = removeOrphans(join(root, "side-chats"));
  assert.deepEqual(removed, [join(goneDir, "orphan.jsonl")]);
  assert.deepEqual(readdirSync(goneDir), ["fresh-orphan.jsonl"]);
  assert.deepEqual(readdirSync(liveDir), ["kept.jsonl"]);
  assert.equal(existsSync(join(root, "side-chats", "empty")), false);
});
