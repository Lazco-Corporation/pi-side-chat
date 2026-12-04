import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { ThinkingLevel } from "./child.ts";
import { matchHighRisk } from "./highRisk.ts";
import { formatReviewBlockedReason, type ReviewDecision, type ReviewRequest } from "./reviewer.ts";
import { describeToolCall } from "./toolCall.ts";

/**
 * What a side chat does with each of its tool calls: run it at once, or let the reviewer decide.
 *
 * It is apart from `SideChat` so that every path can be tested without an agent session.
 */

export interface ReviewerChoice {
  model: Model<Api>;
  effort: ThinkingLevel;
  /** Set when the chosen reviewer model has no key or login, so the side chat's model reviews instead. */
  unavailable?: string;
}

/** A review in progress, for the overlay. */
export interface ActiveReview {
  toolName: string;
  summary: string;
  riskLabels: string[];
  abort: AbortController;
}

export interface ToolGateDeps {
  cwd: string;
  modelRegistry: ModelRegistry;
  isClosed(): boolean;
  reviewer(): ReviewerChoice | undefined;
  userMessages(): string[];
  mainThreadState(): string;
  review(request: ReviewRequest): Promise<ReviewDecision>;
  /** Shows the review while it runs. Returns the function that ends it. */
  startReview(review: ActiveReview): () => void;
}

export type ToolGateResult = { block: true; reason: string } | undefined;

function blocked(reason: string): ToolGateResult {
  return { block: true, reason: formatReviewBlockedReason(reason) };
}

export async function gateToolCall(toolName: string, input: unknown, deps: ToolGateDeps): Promise<ToolGateResult> {
  const risks = matchHighRisk(toolName, input, deps.cwd);
  if (risks.length === 0) return undefined;
  if (deps.isClosed()) return blocked("The side chat was closed.");
  const reviewer = deps.reviewer();
  if (!reviewer) return blocked("No reviewer model with a key or login is available.");

  const active: ActiveReview = {
    toolName,
    summary: describeToolCall(toolName, input),
    riskLabels: risks.map((risk) => risk.label),
    abort: new AbortController(),
  };
  const end = deps.startReview(active);
  try {
    const decision = await deps.review({
      modelRegistry: deps.modelRegistry,
      model: reviewer.model,
      effort: reviewer.effort,
      cwd: deps.cwd,
      toolName,
      input,
      risks,
      userMessages: deps.userMessages(),
      mainThreadState: deps.mainThreadState(),
      signal: active.abort.signal,
    });
    if (decision.allowed) return undefined;
    const fallbackNote = reviewer.unavailable
      ? ` (Reviewed by ${reviewer.model.provider}/${reviewer.model.id}, because ${reviewer.unavailable} has no key or login.)`
      : "";
    return blocked(`${decision.reason}${fallbackNote}`);
  } catch (error) {
    return blocked(`Reviewer call failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    end();
  }
}
