import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_REVIEW_EFFORT, loadReviewConfig, reviewConfigPath, saveReviewConfig } from "../src/reviewConfig.ts";

test("missing config returns the default effort and follows the side chat model", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-side-chat-cfg-"));
  try {
    assert.deepEqual(loadReviewConfig(dir), { effort: DEFAULT_REVIEW_EFFORT });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveReviewConfig persists effort and optional custom model", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-side-chat-cfg-"));
  try {
    saveReviewConfig(dir, { model: { provider: "acme", id: "guard-1" }, effort: "medium" });
    assert.deepEqual(loadReviewConfig(dir), { model: { provider: "acme", id: "guard-1" }, effort: "medium" });

    saveReviewConfig(dir, { effort: "minimal" });
    assert.deepEqual(loadReviewConfig(dir), { effort: "minimal" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("corrupt or invalid config falls back safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-side-chat-cfg-"));
  try {
    writeFileSync(reviewConfigPath(dir), "{not json", "utf8");
    assert.deepEqual(loadReviewConfig(dir), { effort: DEFAULT_REVIEW_EFFORT });

    writeFileSync(reviewConfigPath(dir), JSON.stringify({ effort: "bogus", model: { provider: "", id: "x" } }), "utf8");
    assert.deepEqual(loadReviewConfig(dir), { effort: DEFAULT_REVIEW_EFFORT });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
