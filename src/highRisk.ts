import { homedir } from "node:os";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { CHANGE_TOOL_NAMES, resolveToolPath } from "./changes.ts";
import { type SimpleCommand, simpleCommands } from "./shellCommand.ts";
import { isSideChatTool } from "./toolCall.ts";

/**
 * The high-risk list: the side chat calls that the reviewer model checks before they run.
 *
 * A side chat shares the working directory with a main agent that may be running. The side chat
 * model is told to leave the main thread's work alone, and these rules catch the calls where it did
 * not: shared state such as git, dependencies, files that `bash` rewrites, and processes, plus
 * actions that leave the machine or cannot be undone. Every other call runs at once.
 *
 * Every MCP tool call is on the list. An MCP tool can read or change data outside the working
 * directory, and its arguments have no common shape that a rule could read.
 *
 * `edit` and `write` inside the working directory are not on the list, because the stop on the main
 * agent's stale writes in `changes.ts` already covers a clash on one file. `bash` writes are not
 * tracked there, so the list covers them.
 */

export interface HighRiskMatch {
  ruleId: string;
  label: string;
  reason: string;
}

interface CommandRule {
  id: string;
  label: string;
  reason: string;
  matches: (command: SimpleCommand, cwd: string) => boolean;
}

interface TextRule {
  id: string;
  label: string;
  reason: string;
  pattern: RegExp;
}

const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
const GIT_TREE_COMMANDS: ReadonlySet<string> = new Set([
  "add",
  "am",
  "apply",
  "checkout",
  "cherry-pick",
  "clean",
  "commit",
  "filter-branch",
  "filter-repo",
  "gc",
  "merge",
  "mv",
  "prune",
  "pull",
  "rebase",
  "reset",
  "restore",
  "revert",
  "rm",
  "switch",
  "update-index",
  "update-ref",
]);
const GIT_READ_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  stash: new Set(["list", "show"]),
  worktree: new Set(["list"]),
  submodule: new Set(["status", "summary", "foreach"]),
  reflog: new Set(["show"]),
};
const GIT_BRANCH_WRITE_OPTIONS = /^(?:-[a-zA-Z]*[dDmMcCf][a-zA-Z]*|--delete|--move|--copy|--force)$/;
const GIT_TAG_WRITE_OPTIONS = /^(?:-[a-zA-Z]*[df][a-zA-Z]*|--delete|--force)$/;

const DEPENDENCY_COMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  npm: new Set(["install", "i", "add", "ci", "uninstall", "remove", "rm", "r", "un", "unlink", "update", "up", "upgrade", "dedupe", "prune", "link", "ln"]),
  pnpm: new Set(["install", "i", "add", "remove", "rm", "uninstall", "un", "update", "up", "upgrade", "dedupe", "prune", "link", "unlink"]),
  yarn: new Set(["install", "add", "remove", "upgrade", "up", "dedupe", "link", "unlink"]),
  bun: new Set(["install", "i", "add", "a", "remove", "rm", "update", "link", "unlink"]),
  pip: new Set(["install", "uninstall"]),
  pip3: new Set(["install", "uninstall"]),
  uv: new Set(["add", "remove", "sync", "lock"]),
  poetry: new Set(["add", "remove", "install", "update", "lock"]),
  cargo: new Set(["add", "remove", "update"]),
  bundle: new Set(["install", "update", "add", "remove"]),
  composer: new Set(["install", "require", "update", "remove"]),
};

const DELETE_COMMANDS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "srm", "trash"]);
const KILL_COMMANDS: ReadonlySet<string> = new Set(["kill", "pkill", "killall"]);
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "fish", "python", "python3", "node", "bun", "deno", "ruby", "perl"]);
const REMOTE_SHELL_COMMANDS: ReadonlySet<string> = new Set(["ssh", "scp", "sftp", "rsync", "nc", "netcat", "telnet"]);
const SYSTEM_COMMANDS: ReadonlySet<string> = new Set([
  "fdisk",
  "parted",
  "diskutil",
  "dd",
  "mount",
  "umount",
  "shutdown",
  "reboot",
  "halt",
  "poweroff",
  "launchctl",
  "systemctl",
  "service",
]);
const OWNERSHIP_COMMANDS: ReadonlySet<string> = new Set(["chown", "chgrp", "chattr"]);

/** The git subcommand and its arguments, after options such as `-C <dir>` that come before it. */
function gitSubcommand(args: readonly string[]): { name: string; args: string[] } | undefined {
  let index = 0;
  while (index < args.length && (args[index] as string).startsWith("-")) {
    const option = args[index] as string;
    index += GIT_VALUE_OPTIONS.has(option) ? 2 : 1;
  }
  const name = args[index];
  return name === undefined ? undefined : { name, args: args.slice(index + 1) };
}

function changesGitTree(args: readonly string[]): boolean {
  const sub = gitSubcommand(args);
  if (!sub) return false;
  if (GIT_TREE_COMMANDS.has(sub.name)) return true;
  const readOnly = GIT_READ_SUBCOMMANDS[sub.name];
  if (readOnly) return sub.args[0] !== undefined ? !readOnly.has(sub.args[0]) : sub.name === "stash";
  if (sub.name === "branch") return sub.args.some((arg) => GIT_BRANCH_WRITE_OPTIONS.test(arg));
  if (sub.name === "tag") return sub.args.some((arg) => GIT_TAG_WRITE_OPTIONS.test(arg));
  return false;
}

function changesDependencies(command: SimpleCommand): boolean {
  const { name, args } = command;
  if ((name === "python" || name === "python3") && args[0] === "-m" && (args[1] === "pip" || args[1] === "pip3")) {
    return args[2] === "install" || args[2] === "uninstall";
  }
  if (name === "uv" && args[0] === "pip") return args[1] === "install" || args[1] === "uninstall";
  if (name === "go") return args[0] === "get" || (args[0] === "mod" && args[1] === "tidy");
  // `yarn` alone installs.
  if (name === "yarn" && args.length === 0) return true;
  const subcommand = args.find((arg) => !arg.startsWith("-"));
  return subcommand !== undefined && (DEPENDENCY_COMMANDS[name]?.has(subcommand) ?? false);
}

function rewritesFilesInBulk(command: SimpleCommand): boolean {
  const { name, args } = command;
  const has = (...flags: string[]) => args.some((arg) => flags.includes(arg));
  switch (name) {
    case "sed":
      return args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"));
    case "perl":
      return args.some((arg) => /^-[a-zA-Z]*i/.test(arg));
    case "prettier":
      return has("--write", "-w");
    case "eslint":
      return has("--fix");
    case "biome":
      return has("--write", "--fix", "--apply", "--apply-unsafe");
    case "ruff":
      return args[0] === "format" ? !has("--check", "--diff") : has("--fix");
    case "black":
    case "rustfmt":
      return !has("--check", "--diff");
    case "cargo":
      return args[0] === "fmt" && !has("--check");
    case "gofmt":
    case "goimports":
      return has("-w");
    case "dprint":
      return args[0] === "fmt";
    case "patch":
      return !has("--dry-run");
    default:
      return false;
  }
}

/** True for a path that a write would change inside the working directory. `/dev/null` and `/tmp` are outside. */
function isInsideWorkspace(cwd: string, path: string): boolean {
  if (path.length === 0) return false;
  const home = homedir();
  const expanded = path.startsWith("~/") || path === "~" ? home + path.slice(1) : path.replace(/^\$HOME(?=\/|$)/, home);
  // A path behind another variable cannot be resolved here, so it counts as inside.
  if (expanded.startsWith("$")) return true;
  const rel = relative(resolve(cwd), resolve(cwd, expanded));
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function writesWorkspaceFile(command: SimpleCommand, cwd: string): boolean {
  if (command.outputs.some((output) => isInsideWorkspace(cwd, output))) return true;
  return command.name === "tee" && command.args.some((arg) => !arg.startsWith("-") && isInsideWorkspace(cwd, arg));
}

function deletesFiles(command: SimpleCommand): boolean {
  if (DELETE_COMMANDS.has(command.name)) return true;
  if (command.name !== "find") return false;
  return command.args.some(
    (arg, index) => arg === "-delete" || ((arg === "-exec" || arg === "-execdir") && command.args[index + 1] === "rm"),
  );
}

function sendsOverNetwork(command: SimpleCommand): boolean {
  if (REMOTE_SHELL_COMMANDS.has(command.name)) return true;
  if (command.name !== "curl" && command.name !== "wget") return false;
  return command.args.some(
    (arg, index) =>
      /^(?:-d|--data(?:-[a-z]+)?|-F|--form|-T|--upload-file|--json|--post-data|--post-file)$/.test(arg) ||
      /^--data(?:-[a-z]+)?=/.test(arg) ||
      ((arg === "-X" || arg === "--request" || arg === "--method") && /^(?:POST|PUT|PATCH|DELETE)$/i.test(command.args[index + 1] ?? "")) ||
      /^(?:-X|--request=|--method=)(?:POST|PUT|PATCH|DELETE)$/i.test(arg),
  );
}

function publishesOrDeploys(command: SimpleCommand): boolean {
  const { name, args } = command;
  const first = args[0];
  const second = args[1];
  switch (name) {
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
    case "cargo":
      return first === "publish" || (name === "bun" && first === "pm" && second === "publish");
    case "twine":
      return first === "upload";
    case "gh":
      return (
        (first === "release" && ["create", "delete", "edit", "upload"].includes(second ?? "")) ||
        (first === "pr" && ["merge", "close"].includes(second ?? "")) ||
        (first === "repo" && ["delete", "archive", "rename", "edit"].includes(second ?? "")) ||
        (first === "api" && args.some((arg, index) => (arg === "-X" || arg === "--method") && !/^GET$/i.test(args[index + 1] ?? "")))
      );
    case "docker":
      return ["push", "rm", "rmi", "kill", "stop"].includes(first ?? "") || (first === "system" && second === "prune") || (first === "compose" && second === "down");
    case "kubectl":
      return ["delete", "apply", "patch", "replace", "scale", "create", "edit", "rollout", "drain"].includes(first ?? "");
    case "terraform":
    case "tofu":
      return first === "apply" || first === "destroy" || first === "import";
    case "helm":
      return ["install", "uninstall", "delete", "upgrade", "rollback"].includes(first ?? "");
    case "fly":
    case "flyctl":
    case "firebase":
      return first === "deploy";
    case "wrangler":
      return first === "deploy" || first === "publish";
    case "vercel":
      return first === "deploy" || args.includes("--prod");
    default:
      return false;
  }
}

function changesPermissions(command: SimpleCommand): boolean {
  if (OWNERSHIP_COMMANDS.has(command.name)) return true;
  if (command.name !== "chmod") return false;
  return command.args.some((arg) => /^(?:-[a-zA-Z]*R[a-zA-Z]*|--recursive|0?777|0?666|[ao]?\+w|.*\+s)$/.test(arg));
}

export const COMMAND_RULES: readonly CommandRule[] = [
  {
    id: "git-working-tree",
    label: "git working tree change",
    reason: "Changes the git working tree, index, HEAD, branches, or stash that the main thread also uses.",
    matches: (command) => command.name === "git" && changesGitTree(command.args),
  },
  {
    id: "git-push",
    label: "git push",
    reason: "Pushes commits or refs to a remote repository.",
    matches: (command) => command.name === "git" && gitSubcommand(command.args)?.name === "push",
  },
  {
    id: "dependency-change",
    label: "dependency change",
    reason: "Installs, removes, or updates dependencies, which changes the lockfile and installed packages that the main thread uses.",
    matches: changesDependencies,
  },
  {
    id: "bulk-rewrite",
    label: "bulk file rewrite",
    reason: "Rewrites files in place with a formatter, a fixer, `sed -i`, or `patch`, which the main thread is not told about.",
    matches: rewritesFilesInBulk,
  },
  {
    id: "shell-file-write",
    label: "shell file write",
    reason: "Writes a file in the working directory through a shell redirect or `tee`, which the main thread is not told about.",
    matches: writesWorkspaceFile,
  },
  {
    id: "delete-files",
    label: "delete files",
    reason: "Deletes files or folders that the main thread may use.",
    matches: deletesFiles,
  },
  {
    id: "move-files",
    label: "move files",
    reason: "Moves or renames files that the main thread may use.",
    matches: (command) => command.name === "mv",
  },
  {
    id: "process-kill",
    label: "kill process",
    reason: "Stops processes, which can include the main thread's servers, watchers, or test runs.",
    matches: (command) => KILL_COMMANDS.has(command.name),
  },
  {
    id: "remote-script",
    label: "remote script execution",
    reason: "Pipes downloaded content into a shell or an interpreter.",
    matches: (command) => command.pipedFromDownload && SCRIPT_RUNNERS.has(command.name),
  },
  {
    id: "network-send",
    label: "network send",
    reason: "Sends data to a remote host, or opens a remote shell or file transfer.",
    matches: sendsOverNetwork,
  },
  {
    id: "publish-or-deploy",
    label: "publish or deploy",
    reason: "Publishes packages, changes GitHub resources, or changes container or cloud infrastructure.",
    matches: publishesOrDeploys,
  },
  {
    id: "privilege-escalation",
    label: "privilege escalation",
    reason: "Runs a command with elevated privileges.",
    matches: (command) => command.elevated || command.name === "su",
  },
  {
    id: "system-or-disk",
    label: "system/disk operation",
    reason: "Changes disks, partitions, mounts, services, or the power state of the machine.",
    matches: (command) => SYSTEM_COMMANDS.has(command.name) || command.name.startsWith("mkfs"),
  },
  {
    id: "permission-change",
    label: "permission/ownership change",
    reason: "Changes file ownership, recursive permissions, world-writable modes, or setuid bits.",
    matches: changesPermissions,
  },
];

/** Rules on the raw text, for what a command names in its arguments rather than in its program. */
export const TEXT_RULES: readonly TextRule[] = [
  {
    id: "database-destructive",
    label: "destructive database query",
    reason: "Runs destructive SQL or flushes a cache.",
    pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM|FLUSHALL|FLUSHDB)\b/i,
  },
  {
    id: "sensitive-system-path",
    label: "sensitive system path",
    reason: "Names a system path, a shell profile, or SSH, cloud, or agent credentials.",
    pattern:
      /(?:^|[\s"'=<>])(?:\/(?:etc|System|usr\/local\/bin)\/|(?:~|\$HOME)\/(?:\.ssh|\.aws|\.gnupg|\.pi\/agent\/auth|\.bashrc|\.zshrc|\.profile)\b)/,
  },
];

const SENSITIVE_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\.(?!example$|sample$|template$).+)?$/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\..+)?$/i,
  /^authorized_keys$/i,
  /^\.(?:npmrc|pypirc|netrc)$/i,
  /^(?:credentials|secrets)(?:\.[^.]+)?$/i,
  /^kubeconfig$/i,
];

const SENSITIVE_DIR_SEGMENTS: ReadonlySet<string> = new Set([".ssh", ".aws", ".gnupg"]);

function matchHighRiskFile(cwd: string, absolutePath: string): HighRiskMatch[] {
  const matches: HighRiskMatch[] = [];
  if (!isInsideWorkspace(cwd, absolutePath)) {
    matches.push({
      ruleId: "outside-workspace",
      label: "write outside workspace",
      reason: `Targets a file outside the working directory (${absolutePath}).`,
    });
  }
  const segments = absolutePath.split(/[\\/]+/).filter((segment) => segment.length > 0);
  if (segments.includes(".git")) {
    matches.push({
      ruleId: "git-internals",
      label: "modify .git internals",
      reason: "Changes git metadata or hooks under .git/.",
    });
  }
  const name = basename(absolutePath);
  if (
    segments.some((segment) => SENSITIVE_DIR_SEGMENTS.has(segment)) ||
    SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(name))
  ) {
    matches.push({
      ruleId: "sensitive-file",
      label: "modify sensitive file",
      reason: `Targets a credential, key, or environment file (${name}).`,
    });
  }
  return matches;
}

function matchHighRiskCommand(command: string, cwd: string): HighRiskMatch[] {
  const commands = simpleCommands(command);
  const matches: HighRiskMatch[] = [];
  for (const rule of COMMAND_RULES) {
    if (commands.some((simple) => rule.matches(simple, cwd))) matches.push({ ruleId: rule.id, label: rule.label, reason: rule.reason });
  }
  for (const rule of TEXT_RULES) {
    if (rule.pattern.test(command)) matches.push({ ruleId: rule.id, label: rule.label, reason: rule.reason });
  }
  return matches;
}

export const MCP_TOOL_MATCH: HighRiskMatch = {
  ruleId: "mcp-tool",
  label: "MCP tool call",
  reason: "Calls an MCP server tool, which can read or change data outside the working directory.",
};

/** The rules that a side chat tool call matches. No match means the call runs at once. */
export function matchHighRisk(toolName: string, input: unknown, cwd: string): HighRiskMatch[] {
  if (!isSideChatTool(toolName)) return [MCP_TOOL_MATCH];
  if (CHANGE_TOOL_NAMES.has(toolName)) {
    const path = resolveToolPath(cwd, input);
    return path === undefined ? [] : matchHighRiskFile(cwd, path);
  }
  if (toolName === "bash" && typeof input === "object" && input !== null) {
    const command = (input as Record<string, unknown>).command;
    if (typeof command !== "string" || command.trim().length === 0) return [];
    return matchHighRiskCommand(command, cwd);
  }
  return [];
}
