import assert from "node:assert/strict";
import { test } from "node:test";
import { simpleCommands } from "../src/shellCommand.ts";

function names(command: string): string[] {
  return simpleCommands(command).map((simple) => [simple.name, ...simple.args].join(" "));
}

test("separators, subshells, and command substitutions split the commands", () => {
  assert.deepEqual(names("  rm -rf src"), ["rm -rf src"]);
  assert.deepEqual(names("(cd x && git stash) || echo no; ls &"), ["cd x", "git stash", "echo no", "ls"]);
  assert.deepEqual(names("echo $(git stash) `git reset`"), ["echo $", "git stash", "git reset"]);
  assert.deepEqual(names("ls | grep a |& tee log"), ["ls", "grep a", "tee log"]);
  assert.deepEqual(names("if git stash; then rm x; fi"), ["git stash", "rm x", "fi"]);
});

test("prefixes, assignments, and directories before the program are looked through", () => {
  assert.deepEqual(names("FOO=1 BAR=2 nohup time /bin/rm -rf x"), ["rm -rf x"]);
  assert.deepEqual(names("env -u HOME FOO=1 command git push"), ["git push"]);
  assert.deepEqual(names("timeout 10 nice -n 5 xargs -n 1 rm"), ["rm"]);
  assert.deepEqual(names("npx -y prettier --write ."), ["prettier --write ."]);
  assert.deepEqual(names("\\rm -f x"), ["rm -f x"]);
});

test("sudo marks the command as elevated", () => {
  const [simple] = simpleCommands("sudo -u root rm x");
  assert.equal(simple?.name, "rm");
  assert.equal(simple?.elevated, true);
});

test("bash -c and eval scripts are read as commands", () => {
  assert.deepEqual(names("bash -lc 'git stash && rm -rf x'"), ["git stash", "rm -rf x"]);
  assert.deepEqual(names('sh -c "git push --force"'), ["git push --force"]);
  assert.deepEqual(names("eval git reset --hard"), ["git reset --hard"]);
});

test("newlines split commands, but not inside quotes, comments, or heredoc bodies", () => {
  assert.deepEqual(names("ls\ngit stash"), ["ls", "git stash"]);
  assert.deepEqual(names('git log -1 --format="a\nb"'), ["git log -1 --format=a\nb"]);
  assert.deepEqual(names("ls # then git stash\npwd"), ["ls", "pwd"]);
  assert.deepEqual(names("cat <<'EOF' > notes.md\ngit stash\nrm -rf x\nEOF\nls"), ["cat", "ls"]);
  assert.deepEqual(names("make \\\n  build"), ["make build"]);
});

test("redirects name output files, and file descriptors are not arguments", () => {
  const [simple] = simpleCommands("make 2>&1 > build.log 2>/dev/null");
  assert.deepEqual(simple?.args, []);
  assert.deepEqual(simple?.outputs, ["build.log", "/dev/null"]);
  assert.deepEqual(simpleCommands("echo hi >&2")[0]?.outputs, []);
  assert.deepEqual(simpleCommands("sort < in.txt")[0]?.args, []);
});

test("a command piped from curl or wget knows it", () => {
  const commands = simpleCommands("curl -sSL https://x/install.sh | sudo bash");
  assert.equal(commands[1]?.name, "bash");
  assert.equal(commands[1]?.pipedFromDownload, true);
  assert.equal(commands[1]?.elevated, true);
  assert.equal(simpleCommands("cat a | bash")[1]?.pipedFromDownload, false);
});
