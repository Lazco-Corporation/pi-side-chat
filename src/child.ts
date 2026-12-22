import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  type ExtensionFactory,
  getAgentDir,
  type InlineExtension,
  type ModelRegistry,
  type SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { McpSource } from "./mcpSource.ts";
import { BUILTIN_TOOL_NAMES } from "./toolCall.ts";

/**
 * Builds the agent session of a side chat inside the pi process.
 *
 * The child reads the main session's live system prompt, so it follows the same instructions, and
 * it loads no skills or context files of its own: those already shaped that prompt. Of the main
 * session's extensions it loads only its MCP support, so that the side chat can call the same MCP
 * tools. Their tools and the side chat's own gate are its only extensions.
 */

/** Pi's own thinking levels, which `createAgentSession` accepts. */
export type ThinkingLevel = NonNullable<NonNullable<Parameters<typeof createAgentSession>[0]>["thinkingLevel"]>;

/** How long a side chat's extensions get to clean up, so that a stuck one cannot hold up a close. */
const SHUTDOWN_TIMEOUT_MS = 3_000;

export interface ChildSessionInput {
  cwd: string;
  systemPrompt: string;
  sessionManager: SessionManager;
  model: Model<Api> | undefined;
  thinkingLevel: ThinkingLevel | undefined;
  modelRegistry: ModelRegistry;
  /** The main session's MCP support. Undefined leaves MCP out. */
  mcp: McpSource | undefined;
  /** The main session's project trust, so that the side chat reads the same project MCP servers. */
  projectTrusted: boolean;
  gate: ExtensionFactory;
  customTools: ToolDefinition[];
}

/**
 * Turns off cache warming for a side chat, whatever the user's settings say.
 *
 * Warming keeps a side chat's prompt cache alive while it waits, with one paid request each time.
 * Most side chats get no further question, so in real use the warming cost more than it saved.
 * The getter is replaced instead of the setting, so a reload cannot turn warming back on, and the
 * settings file stays as the user wrote it.
 */
export function withoutCacheWarming(settingsManager: SettingsManager): SettingsManager {
  settingsManager.getCacheWarmingMode = () => "off";
  return settingsManager;
}

/** Pi's built-in MCP, with the codemode and tool search tools that reach the MCP tools it does not declare. */
function builtinMcpExtensions(): InlineExtension[] {
  return [
    { name: "codemode", factory: createCodemodeExtension(), replaceable: true },
    { name: "tool-search", factory: createToolSearchExtension(), replaceable: true },
    { name: "mcp", factory: createMcpExtension(), replaceable: true },
  ];
}

export async function createChildSession(input: ChildSessionInput): Promise<AgentSession> {
  const agentDir = getAgentDir();
  const settingsManager = withoutCacheWarming(SettingsManager.create(input.cwd, agentDir, { projectTrusted: input.projectTrusted }));
  const loader = new DefaultResourceLoader({
    cwd: input.cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    ...(input.mcp?.kind === "extension" ? { additionalExtensionPaths: [input.mcp.path] } : {}),
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPromptOverride: () => input.systemPrompt,
    appendSystemPromptOverride: () => [],
    extensionFactories: [...(input.mcp?.kind === "builtin" ? builtinMcpExtensions() : []), input.gate],
  });
  await loader.reload();
  // Since Pi 0.80.8 the session takes the model runtime, while an extension context exposes only the
  // registry. Passing the runtime behind the registry keeps the main session's providers and logins.
  const modelRuntime = (input.modelRegistry as unknown as { runtime?: unknown }).runtime;
  const { session } = await createAgentSession({
    cwd: input.cwd,
    sessionManager: input.sessionManager,
    settingsManager,
    resourceLoader: loader,
    ...(input.model ? { model: input.model } : {}),
    ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
    ...(modelRuntime !== undefined ? { modelRuntime } : {}),
    // Not an allowlist: an allowlist also drops the MCP tools, whose names are not known before the
    // MCP extension registers them. The built-in tools of the side chat are turned on below instead.
    noTools: "builtin",
    customTools: input.customTools,
  } as Parameters<typeof createAgentSession>[0]);
  try {
    // Starts the MCP extension, which works from `session_start`.
    await session.bindExtensions({});
    session.setActiveToolsByName([...new Set([...BUILTIN_TOOL_NAMES, ...session.getActiveToolNames()])]);
  } catch (error) {
    await shutdownChildSession(session);
    throw error;
  }
  return session;
}

/**
 * Ends a side chat's session. `dispose()` alone skips `session_shutdown`, so the MCP extension
 * would keep its servers and timers running after the side chat is gone.
 */
export async function shutdownChildSession(session: AgentSession): Promise<void> {
  try {
    await session.abort();
    const runner = session.extensionRunner;
    if (runner.hasHandlers("session_shutdown")) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        runner.emit({ type: "session_shutdown", reason: "quit" }),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
          timer.unref();
        }),
      ]);
      clearTimeout(timer);
    }
  } catch {
    // A failed cleanup must not keep the session from being disposed.
  } finally {
    session.dispose();
  }
}
