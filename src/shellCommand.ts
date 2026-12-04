import { basename } from "node:path";
import { parse, type ParseEntry } from "shell-quote";

/**
 * Splits a `bash` command line into the simple commands that it runs.
 *
 * The high-risk rules match on these commands, not on the raw text, so a rule for `git stash` also
 * catches `cd sub && git -C . stash`, `(git stash)`, and `FOO=1 nohup git stash`. The goal is the
 * forms that a model writes on its own, not a full shell grammar.
 */

export interface SimpleCommand {
  /** The program, without its directory: `/bin/rm` reads as `rm`. */
  name: string;
  args: string[];
  /** The files that `>`, `>>`, `>|`, or `&>` write to. */
  outputs: string[];
  /** True when the previous command of the same pipeline is `curl` or `wget`. */
  pipedFromDownload: boolean;
  /** True when `sudo`, `doas`, or `pkexec` runs the command. */
  elevated: boolean;
}

const SEPARATOR_OPS: ReadonlySet<string> = new Set([";", ";;", "&", "&&", "||", "(", ")", "<("]);
const PIPE_OPS: ReadonlySet<string> = new Set(["|", "|&"]);
const OUTPUT_OPS: ReadonlySet<string> = new Set([">", ">>", ">|", "&>", "&>>"]);
const INPUT_OPS: ReadonlySet<string> = new Set(["<", "<<", "<&"]);
const SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
const DOWNLOADERS: ReadonlySet<string> = new Set(["curl", "wget"]);
const ELEVATORS: ReadonlySet<string> = new Set(["sudo", "doas", "pkexec"]);
/** Words that run the command after them: the rules look through them to that command. */
const PREFIXES: ReadonlySet<string> = new Set([
  "command",
  "builtin",
  "exec",
  "nohup",
  "time",
  "nice",
  "ionice",
  "timeout",
  "env",
  "xargs",
  "npx",
  "bunx",
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "!",
  "{",
]);
/** Options of a prefix that take the next word as their value. */
const PREFIX_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "-n", "-p"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  xargs: new Set(["-n", "-I", "-L", "-P", "-d", "-s", "-E", "-a", "--max-args", "--max-procs", "--delimiter"]),
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "--user", "--group"]),
  doas: new Set(["-u", "-C"]),
  npx: new Set(["-p", "--package", "-c", "--call"]),
};
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const MAX_NESTING = 3;

/** The simple commands of `command`, in order. Text inside `bash -c` and `eval` counts too. */
export function simpleCommands(command: string, depth = 0): SimpleCommand[] {
  const tokens = parse(flattenScript(command), (key) => `$${key}`);
  const commands: SimpleCommand[] = [];
  let words: string[] = [];
  let outputs: string[] = [];
  let pipedFromDownload = false;
  let pendingRedirect: "output" | "input" | undefined;

  const finish = (nextIsPipe: boolean): void => {
    const unwrapped = words.length > 0 ? unwrap(words, outputs, pipedFromDownload, depth) : [];
    commands.push(...unwrapped);
    const last = unwrapped.at(-1);
    pipedFromDownload = nextIsPipe && last !== undefined && DOWNLOADERS.has(last.name);
    words = [];
    outputs = [];
  };

  for (const token of tokens) {
    const word = wordOf(token);
    if (word !== undefined) {
      if (pendingRedirect === "output") outputs.push(word);
      else if (pendingRedirect === undefined) words.push(word);
      pendingRedirect = undefined;
      continue;
    }
    const op = typeof token === "object" && "op" in token ? token.op : undefined;
    if (op === undefined) continue;
    if (OUTPUT_OPS.has(op) || INPUT_OPS.has(op) || op === ">&") {
      // `2>&1` parses as `2`, `>&`, `1`: the file descriptor is not an argument of the command.
      if (/^\d+$/.test(words.at(-1) ?? "")) words.pop();
      pendingRedirect = INPUT_OPS.has(op) ? "input" : "output";
      continue;
    }
    if (PIPE_OPS.has(op)) finish(true);
    else if (SEPARATOR_OPS.has(op)) finish(false);
  }
  finish(false);
  // `>&2` names a file descriptor, not a file.
  for (const simple of commands) simple.outputs = simple.outputs.filter((output) => !/^\d+$/.test(output));
  return commands;
}

function wordOf(token: ParseEntry | string): string | undefined {
  if (typeof token === "string") return token;
  if ("op" in token && token.op === "glob") return (token as { pattern: string }).pattern;
  return undefined;
}

function unwrap(
  words: readonly string[],
  outputs: string[],
  pipedFromDownload: boolean,
  depth: number,
): SimpleCommand[] {
  let rest = [...words];
  let elevated = false;
  for (;;) {
    while (rest.length > 0 && ASSIGNMENT.test(rest[0] as string)) rest.shift();
    const first = rest[0];
    if (first === undefined) return [];
    const name = basename(first);
    if (ELEVATORS.has(name)) {
      elevated = true;
      rest = skipOptions(rest.slice(1), PREFIX_VALUE_OPTIONS[name]);
      continue;
    }
    if (name === "su") return [{ name, args: rest.slice(1), outputs, pipedFromDownload, elevated: true }];
    if (PREFIXES.has(name)) {
      rest = skipOptions(rest.slice(1), PREFIX_VALUE_OPTIONS[name]);
      // `timeout 10 cmd` and `nice 5 cmd`: the first plain word is a number, not the command.
      if ((name === "timeout" || name === "nice") && /^\d/.test(rest[0] ?? "")) rest.shift();
      continue;
    }
    const args = rest.slice(1);
    if (depth < MAX_NESTING) {
      const script = name === "eval" ? args.join(" ") : SHELLS.has(name) ? shellScriptArgument(args) : undefined;
      if (script !== undefined) {
        const inner = simpleCommands(script, depth + 1);
        for (const command of inner) command.elevated ||= elevated;
        return inner;
      }
    }
    return [{ name, args, outputs, pipedFromDownload, elevated }];
  }
}

function skipOptions(words: string[], valueOptions: ReadonlySet<string> | undefined): string[] {
  let index = 0;
  while (index < words.length) {
    const word = words[index] as string;
    if (ASSIGNMENT.test(word)) {
      index++;
      continue;
    }
    if (!word.startsWith("-") || word === "-") break;
    index += valueOptions?.has(word) ? 2 : 1;
    if (word === "--") break;
  }
  return words.slice(index);
}

/** The script of `bash -c '<script>'`, `sh -ec '<script>'`, and the like. */
function shellScriptArgument(args: readonly string[]): string | undefined {
  const index = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Makes a multi-line script one line that `shell-quote` can split.
 *
 * Unquoted newlines and backticks become `;`, comments and line continuations go, and heredoc
 * bodies go, because their lines are data for a command, not commands.
 */
function flattenScript(script: string): string {
  let output = "";
  let quote: "'" | '"' | undefined;
  let pendingHeredocs: { delimiter: string; stripTabs: boolean }[] = [];
  let index = 0;
  while (index < script.length) {
    const char = script[index] as string;
    if (quote) {
      output += char;
      if (char === "\\" && quote === '"' && index + 1 < script.length) {
        output += script[index + 1];
        index += 2;
        continue;
      }
      if (char === quote) quote = undefined;
      index++;
      continue;
    }
    if (char === "\\" && script[index + 1] === "\n") {
      index += 2;
      continue;
    }
    if (char === "\\" && index + 1 < script.length) {
      output += char + script[index + 1];
      index += 2;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      output += char;
      index++;
      continue;
    }
    if (char === "#" && (index === 0 || /\s|;|&|\||\(/.test(script[index - 1] as string))) {
      while (index < script.length && script[index] !== "\n") index++;
      continue;
    }
    if (char === "<" && script[index + 1] === "<" && script[index + 2] !== "<") {
      const heredoc = /^<<(-?)\s*(['"]?)([A-Za-z0-9_]+)\2/.exec(script.slice(index));
      if (heredoc) {
        pendingHeredocs.push({ delimiter: heredoc[3] as string, stripTabs: heredoc[1] === "-" });
        // The redirect stays, so the delimiter is not read as an argument of the command.
        output += `<< ${heredoc[3]}`;
        index += heredoc[0].length;
        continue;
      }
    }
    if (char === "\n") {
      output += " ; ";
      index++;
      for (const heredoc of pendingHeredocs) index = skipHeredocBody(script, index, heredoc.delimiter, heredoc.stripTabs);
      pendingHeredocs = [];
      continue;
    }
    output += char === "`" ? " ; " : char;
    index++;
  }
  return output;
}

function skipHeredocBody(script: string, start: number, delimiter: string, stripTabs: boolean): number {
  let index = start;
  while (index < script.length) {
    const end = script.indexOf("\n", index);
    const line = script.slice(index, end < 0 ? script.length : end);
    index = end < 0 ? script.length : end + 1;
    if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
  }
  return index;
}
