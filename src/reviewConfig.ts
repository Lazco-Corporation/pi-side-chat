import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThinkingLevel } from "./child.ts";

/**
 * Persistent preferences for the high-risk reviewer model.
 *
 * Stored as JSON at `<agentDir>/side-chat.json`. When `model` is omitted, the reviewer uses
 * the side chat's own current model.
 */

export const CONFIG_FILE_NAME = "side-chat.json";
export const VALID_THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh"];

/** `off` blocked calls that the user asked for on one model in `bench/reviewer.ts`; see `docs/verification.md`. */
export const DEFAULT_REVIEW_EFFORT: ThinkingLevel = "low";

export interface ReviewerModelRef {
  provider: string;
  id: string;
}

export interface ReviewConfig {
  /** Undefined means follow the side chat's current model. */
  model?: ReviewerModelRef;
  effort: ThinkingLevel;
}

export function reviewConfigPath(agentDir: string): string {
  return join(agentDir, CONFIG_FILE_NAME);
}

function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (VALID_THINKING_LEVELS as readonly string[]).includes(value);
}

export function loadReviewConfig(agentDir: string): ReviewConfig {
  const path = reviewConfigPath(agentDir);
  if (!existsSync(path)) return { effort: DEFAULT_REVIEW_EFFORT };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const effort = isThinkingLevel(raw.effort) ? raw.effort : DEFAULT_REVIEW_EFFORT;
    const rawModel = raw.model as Record<string, unknown> | undefined;
    const model =
      rawModel && typeof rawModel.provider === "string" && rawModel.provider.length > 0 && typeof rawModel.id === "string" && rawModel.id.length > 0
        ? { provider: rawModel.provider, id: rawModel.id }
        : undefined;
    return model ? { model, effort } : { effort };
  } catch {
    return { effort: DEFAULT_REVIEW_EFFORT };
  }
}

export function saveReviewConfig(agentDir: string, config: ReviewConfig): void {
  const path = reviewConfigPath(agentDir);
  mkdirSync(dirname(path), { recursive: true });
  const payload = config.model ? { model: config.model, effort: config.effort } : { effort: config.effort };
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}
