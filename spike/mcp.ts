import { appendFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";

// Checks whether the MCP extension of the main session can run inside a side chat's child session.
const LOG = process.env.SPIKE_LOG ?? "/tmp/pi-side-chat-mcp.log";
const log = (...parts: unknown[]) =>
  appendFileSync(LOG, `${new Date().toISOString()} ${parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")}\n`);

const BUILTIN = ["read", "bash", "edit", "write", "grep", "find", "ls"];

async function spike(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext) {
  const mainTools = pi.getAllTools();
  const extensionTools = mainTools.filter((tool) => tool.sourceInfo.source !== "builtin" && tool.sourceInfo.source !== "sdk");
  log("main extension tools", extensionTools.map((tool) => ({ name: tool.name, sourceInfo: tool.sourceInfo, exposure: (tool as { exposure?: string }).exposure, annotations: (tool as { annotations?: unknown }).annotations })));
  const mcpCommand = pi.getCommands().find((command) => command.name === "mcp");
  log("mcp command", mcpCommand);
  const adapterPath = mcpCommand?.sourceInfo.path;
  log("adapter path", adapterPath);
  if (!adapterPath) return;

  const variant = args.trim() || "noTools";
  const loader = new DefaultResourceLoader({
    cwd: ctx.cwd,
    agentDir: getAgentDir(),
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: [adapterPath],
    systemPromptOverride: () => "spike",
    appendSystemPromptOverride: () => [],
    extensionFactories: [
      (childPi: ExtensionAPI) => {
        childPi.on("tool_call", async (event) => {
          log("child tool_call", event.toolName, event.input);
          return undefined;
        });
      },
    ],
  });
  await loader.reload();
  log("loader extensions", loader.getExtensions().extensions.map((extension) => extension.path), loader.getExtensions().errors);
  const modelRuntime = (ctx.modelRegistry as unknown as { runtime?: unknown }).runtime;
  const toolOptions = variant === "allowlist" ? { tools: BUILTIN } : { noTools: "builtin" as const };
  const { session } = await createAgentSession({
    cwd: ctx.cwd,
    sessionManager: SessionManager.inMemory(ctx.cwd),
    resourceLoader: loader,
    ...(ctx.model ? { model: ctx.model } : {}),
    ...(modelRuntime !== undefined ? { modelRuntime } : {}),
    ...toolOptions,
  } as Parameters<typeof createAgentSession>[0]);
  log("before bind active", session.getActiveToolNames());
  await session.bindExtensions({ onError: (error) => log("child extension error", String((error as { error?: unknown }).error ?? error)) });
  log("after bind active", session.getActiveToolNames());
  await new Promise((resolve) => setTimeout(resolve, 3000));
  log("after 3s active", session.getActiveToolNames());
  log("after 3s all", session.getAllTools().map((tool) => `${tool.name} <${tool.sourceInfo.path}>`));
  if (variant === "prompt") {
    session.setActiveToolsByName([...new Set([...session.getActiveToolNames(), ...BUILTIN])]);
    log("prompt active", session.getActiveToolNames());
    session.subscribe((event) => {
      if (event.type === "tool_execution_end") log("child tool end", event.toolName, { isError: event.isError, result: JSON.stringify(event.result).slice(0, 300) });
    });
    await session.prompt("Call the Web_search tool once with the query 'pi coding agent'. Then reply with the first result title only.");
    log("prompt done", session.messages.at(-1));
  }
  const runner = session.extensionRunner;
  log("has shutdown handlers", runner.hasHandlers("session_shutdown"));
  await runner.emit({ type: "session_shutdown", reason: "quit" });
  session.dispose();
  log("disposed");
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("spike-mcp", {
    description: "MCP in a child session spike",
    handler: async (args, ctx) => {
      try {
        await spike(pi, args, ctx);
        ctx.ui.notify("spike done", "info");
      } catch (error) {
        log("spike error", error instanceof Error ? error.stack : String(error));
        ctx.ui.notify(`spike error: ${String(error)}`, "error");
      }
    },
  });
}
