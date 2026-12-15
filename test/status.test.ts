import assert from "node:assert/strict";
import { test } from "node:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { listOption, MAX_WIDGET_ROWS, stateLabel, statusKey, widgetLines } from "../src/status.ts";

const plainTheme = { fg: (_color: string, text: string) => text } as unknown as Theme;

test("each state has a label, and an unread idle side chat has a new reply", () => {
  assert.deepEqual(stateLabel("reviewing", false), { text: "reviewing", tone: "warning" });
  assert.equal(stateLabel("running", true).text, "running");
  assert.equal(stateLabel("starting", false).text, "starting");
  assert.deepEqual(stateLabel("handoff", false), { text: "writing handoff", tone: "accent" });
  assert.equal(stateLabel("idle", false).text, "idle");
  assert.equal(stateLabel("idle", true).text, "new reply");
});

test("the widget lists each side chat as a tree, folds the rest, and ends with a blank line", () => {
  const rows = Array.from({ length: MAX_WIDGET_ROWS + 2 }, (_, index) => ({
    title: `Chat ${index + 1}`,
    label: stateLabel(index === 0 ? "reviewing" : "idle", false),
  }));
  const lines = widgetLines(rows, plainTheme, 80);
  assert.equal(lines[0], `● Side chats (${rows.length}) · Ctrl+S or /side to open`);
  assert.equal(lines[1], "├─ ◆ Chat 1 · reviewing");
  assert.equal(lines[2], "├─ ◆ Chat 2");
  assert.equal(lines.at(-2), "└─ +2 more");
  assert.equal(lines.at(-1), "");
  assert.equal(lines.length, MAX_WIDGET_ROWS + 3);
});

test("the last row closes the tree, and an idle widget has a dim heading", () => {
  const taggingTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>` } as unknown as Theme;
  const lines = widgetLines(
    [
      { title: "A", label: stateLabel("idle", false) },
      { title: "B", label: stateLabel("idle", false) },
    ],
    taggingTheme,
    200,
  );
  assert.equal(lines[0], "<dim>○</dim> <dim>Side chats (2)</dim> <dim>· Ctrl+S or /side to open</dim>");
  assert.equal(lines[1], "<dim>├─</dim> <muted>◆</muted> A");
  assert.equal(lines[2], "<dim>└─</dim> <muted>◆</muted> B");
});

test("a new reply lights the heading and shows its label", () => {
  const taggingTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>` } as unknown as Theme;
  const lines = widgetLines([{ title: "A", label: stateLabel("idle", true) }], taggingTheme, 200);
  assert.equal(lines[0], "<accent>●</accent> <accent>Side chats (1)</accent> <dim>· Ctrl+S or /side to open</dim>");
  assert.equal(lines[1], "<dim>└─</dim> <success>◆</success> A <dim>·</dim> <success>new reply</success>");
});

test("the widget key changes only when a title or a state changes", () => {
  const rows = [{ title: "A", label: stateLabel("running", false) }];
  assert.equal(statusKey(rows), statusKey([{ title: "A", label: stateLabel("running", false) }]));
  assert.notEqual(statusKey(rows), statusKey([{ title: "A", label: stateLabel("idle", true) }]));
});

test("a /side list row colors its state with the state's tone", () => {
  const taggingTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>` } as unknown as Theme;
  assert.equal(
    listOption(1, { title: "Why?", label: stateLabel("idle", true) }, taggingTheme),
    "2. Why? <dim>·</dim> <success>new reply</success>",
  );
  assert.equal(listOption(0, { title: "Why?", label: stateLabel("reviewing", false) }, taggingTheme), "1. Why? <dim>·</dim> <warning>reviewing</warning>");
});
