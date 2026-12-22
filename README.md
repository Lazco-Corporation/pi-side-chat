<div align="center">

# pi-side-chat

Pi extension: `/side`, `/btw`, and `Ctrl+S` open a side chat beside the main thread, with its own tools, model, and automatic high-risk reviewer.

[![npm](https://img.shields.io/npm/v/@lazco/pi-side-chat)](https://www.npmjs.com/package/@lazco/pi-side-chat) [![License](https://img.shields.io/npm/l/@lazco/pi-side-chat)](LICENSE)

<img src="https://lazco-public-15298932ec.pub.t4.txg1.lazco.cloud/pi-side-chat/demo.gif" width="720" alt="While the main agent works, the user types /btw with a question. A side chat overlay opens and answers, and the main agent keeps working behind it.">

[Demo video](#demo-video) · [Installation](#installation) · [Usage](#usage) · [High-risk review](#high-risk-review) · [Bring back](#bring-back) · [Limitations](#limitations)

</div>

Ask a question while the main agent works, and keep the question out of the main thread.
A side chat is an agent session of its own.
It starts from what the main thread knows, and it can read and change files in the same directory.

## Highlights

- **The main agent keeps working.** A side chat runs as a separate agent session, so it does not interrupt the main run.
- **It starts from the main thread.** It gets the main conversation, plus a digest of up to 8000 characters of what the main agent did since its last finished run. See [what the side chat reads](docs/how-it-works.md#what-the-side-chat-reads).
- **Calls run at once, and a reviewer checks the risky ones.** Everyday calls run without a stop. A reviewer model checks the calls that can clash with the main agent or cannot be undone, such as `git stash`, `bun install`, or `rm`. See [High-risk review](#high-risk-review).
- **Type at once.** Open a side chat with `Ctrl+S` or `/side`, and type in a multi-line editor. `Esc` or `Ctrl+S` closes it, and a run continues in the background.
- **One key to bring back.** Type what the main agent should do, and press `Ctrl+B`. The side chat model writes a short handoff note, and the note and your instruction go to the main agent at once, also while it runs. See [Bring back](#bring-back).
- **The main agent learns what changed.** It gets the names of the files that a side chat changed, and its first write to such a file is stopped. See [Side chat changes](#side-chat-changes).
- **Several side chats, each with its own model.** They run side by side, and they are saved with the main session. See [Several side chats](#several-side-chats).

## Demo video

The 60-second video shows the install, `/btw` while the main agent works, an approval, bring back, a second side chat with its own model, and the `/side` list.
The video and the screenshots show version 0.2.
Since 0.3, the overlay has other keys and a reviewer instead of approvals.
Click the image to play the video.

<a href="https://lazco-public-15298932ec.pub.t4.txg1.lazco.cloud/pi-side-chat/Demo.mp4"><img src="https://lazco-public-15298932ec.pub.t4.txg1.lazco.cloud/pi-side-chat/demo-poster.png" width="720" alt="A frame of the demo video. The side chat overlay answers which function reads the config file, while the main agent shows Working behind it."></a>

## Installation

You need [pi](https://github.com/earendil-works/pi) and Node.js 22.19.0 or later.

```sh
pi install npm:@lazco/pi-side-chat
```

Then run `/reload` in pi.
To check the install, run `pi list`.
The list of user packages shows `npm:@lazco/pi-side-chat`.

## Usage

| Command / Shortcut | What it does |
| --- | --- |
| `Ctrl+S` | The same as `/side`. In the overlay, `Ctrl+S` closes it. |
| `/side <question>` | Starts a new side chat and asks the question. |
| `/btw <question>` | The same as `/side <question>`. |
| `/side` | Lists the side chats, so that you can open one, or start a new empty side chat. |

Pi's own `Ctrl+S` actions are in the session and model pickers, and they still work there.
At start, pi lists the shared key under `[Extension issues]` as `Extension shortcut conflict: 'ctrl+s'`.
You can ignore this line.

For example, while the main agent runs, type:

```text
/btw which function in this repo reads the config file?
```

An overlay opens over the chat, and the side chat answers there.
The title of the overlay is the first line of your first question.
The top right corner shows the model, the thinking level, and the reviewer, for example `review:low`.
When you chose a reviewer model, it shows `review:<model>@<effort>`, with `(fallback)` when that model has no key or login.
The main agent continues, and your question does not go into the main session.

<img src="https://lazco-public-15298932ec.pub.t4.txg1.lazco.cloud/pi-side-chat/side-chat.png" width="720" alt="The side chat overlay of version 0.2 over a busy main thread. Its title is the question, the top right shows claude-sonnet-4-5, off, and ask, and the answer names loadConfig() in src/config.ts.">

A side chat that never got a message goes away when you close it.

### Keys

The editor is always open, so you can type at once.

| Key | Action |
| --- | --- |
| `Enter` | Send the message. While the side chat runs, the message waits under `Queued, goes after this run:` and goes when the run ends. |
| `Shift+Enter`, `Ctrl+J`, or `\` + `Enter` | Insert a new line |
| `Esc` or `Ctrl+S` | Close the overlay (a running side chat continues in the background) |
| `Ctrl+C` | Clear the input box; when the input box is empty, stop a running side chat. Queued messages then come back to the input box. |
| `Ctrl+B` | Bring the side chat back to the main thread, with the text in the editor as the instruction. In this editor, `Ctrl+B` does not move the cursor left: use `←`. |
| `Ctrl+C` while the handoff note is written | Stop the handoff note. Nothing goes to the main thread. |
| `Ctrl+L` | Choose the model of the side chat |
| `Shift+Tab` | Step to the next thinking level of the side chat |
| `Ctrl+R` | Step to the next high-risk reviewer effort (saved) |
| `Alt+R` / `Ctrl+Shift+R` | Choose the high-risk reviewer model, or reset to follow the side chat model (saved) |
| `Ctrl+X` | Copy the newest reply as Markdown |
| `Ctrl+D` | Delete the side chat when the input box is empty (after confirmation) |
| `PgUp` / `PgDn`, `Ctrl+↑` / `Ctrl+↓`, `Ctrl+Home` / `Ctrl+End`, mouse wheel | Scroll the transcript |
| Mouse click (in input) | Move the cursor in the multi-line input |
| Mouse drag (in transcript or input) | Select text and copy it, in fullscreen mode |

## Several side chats

Each `/side <question>` starts a new side chat, and the side chats run side by side.
`Ctrl+S` or `/side` alone lists them, newest first, with **New side chat** at the top.

<img src="https://lazco-public-15298932ec.pub.t4.txg1.lazco.cloud/pi-side-chat/side-chat-list.png" width="720" alt="The /side list with New side chat at the top and two idle side chats below it.">

While side chats exist, a widget above the editor lists each side chat with its state, newest first:

| State | Meaning |
| --- | --- |
| `running` | The side chat works on your message. |
| `reviewing` | A high-risk tool call is being checked by the reviewer model. |
| `writing handoff` | The side chat writes its handoff note for a Bring back. |
| `new reply` | A run ended while its overlay was closed. |
| `idle` | Nothing is new since you last looked. |

A session switch, `/reload`, or quitting pi stops the side chats that run.
When the main session is saved, its side chats are saved too, and they come back when the main session starts again, for example after `/resume`.
See [saved side chats](docs/how-it-works.md#saved-side-chats) for the files and the cleanup.

## Model and thinking level

A new side chat uses the model and the thinking level of the main session at the time you open it.

- Press `Ctrl+L` to choose another model. The list holds the models that have a key or a login. Type to filter the list, then press `Enter`.
- Press `Shift+Tab` to step through the thinking levels that the model supports.

Both shortcuts change only this side chat, from its next run.
The main session and your default model do not change.
While the side chat runs, both wait: let the run end, or press `Ctrl+C` (with an empty input box) to stop it.

## High-risk review

A side chat works in the same directory as the main agent, which may be running.
The side chat is told to leave the main agent's work alone, but a model does not always do as told.
So a call that can clash with the main agent, or that cannot be undone, goes to a reviewer model before it runs.
All other calls run at once, without a stop.

| Kind | Examples |
| --- | --- |
| git state | `git stash`, `checkout`, `switch`, `reset`, `restore`, `add`, `commit`, `merge`, `pull`, `rebase`, `clean`, `branch -D` |
| Dependencies | `bun install`, `npm i`, `pnpm remove`, `pip install`, `go mod tidy` |
| Files that `bash` rewrites | `prettier --write`, `eslint --fix`, `sed -i`, `patch`, `> file` and `tee file` inside the working directory |
| Deletes and moves | `rm`, `find -delete`, `mv` |
| Processes | `kill`, `pkill`, `killall` |
| Leaves the machine | `git push`, `npm publish`, `gh pr merge`, `kubectl apply`, `curl -d`, `ssh`, `curl … \| bash` |
| System | `sudo`, `dd`, `mkfs`, `launchctl`, `chown`, `chmod -R`, destructive SQL, paths such as `/etc/` and `~/.ssh` |
| `edit` and `write` | A file outside the working directory, inside `.git/`, or with secrets, such as `.env` or `*.pem` |
| MCP tools | Every call, also a search or a read. See [MCP tools](#mcp-tools). |

The list reads each command in a line, also after `cd dir &&`, inside `( … )`, `bash -c '…'`, and `$( … )`, and behind `sudo`, `env`, `nohup`, or `npx`.
The list is for a model that forgets its instructions, not for a model that tries to get around them.

The reviewer reads the call, your last three messages in the side chat, and whether the main agent runs and what it did since the side chat started.
It allows a call that you asked for, when the call does not undo the main agent's work.
It blocks a call that you did not ask for, and a call that it is not sure about.
Only your messages count as permission, not a comment in the command.
When the reviewer blocks a call, or when it fails, the transcript shows `⊘ … blocked` with the reason, and the side chat model gets the same reason.
While the reviewer works, the overlay shows `Reviewing high-risk …`, and the widget shows `reviewing`.

By default, the side chat's own model reviews, with the thinking effort `low`.
Press `Ctrl+R` to step through the efforts.
Press `Alt+R` to choose another reviewer model, or **Same as side chat** to go back.
Both settings apply to all side chats, and they are saved in `~/.pi/agent/side-chat.json`.
When the chosen reviewer model has no key or login, the side chat's own model reviews, and the overlay title shows `(fallback)`.
See the [reviewer test runs](docs/verification.md#reviewer-benchmark) for how each effort did.

## MCP tools

A side chat can call the same MCP tools as the main session.
It loads the MCP support that the main session uses: pi's built-in MCP, or an extension that replaces it, such as `pi-mcp-adapter`.

Every MCP call goes to the reviewer first, because an MCP tool can read or change data outside the working directory.
The reviewer allows a call that only reads or searches, when your request needs its result.
It blocks a call that sends, changes, or deletes data, types or clicks in an app or a browser, or reads secrets, unless you asked for it.
With pi's built-in MCP, a `codemode` script goes to the reviewer, and so does each MCP call in the script.

The side chat starts its own MCP servers, apart from the servers of the main session.
So a server that keeps state, such as a browser, does not share that state with the main session.
With pi's built-in MCP, each side chat starts all enabled servers when its first message goes out.
With `pi-mcp-adapter`, a server starts only when the side chat first calls it.
The servers stop when you delete the side chat, or when the main session ends.

## Bring back

Press `Ctrl+B` to give the main thread what the side chat found.
First, the side chat model writes a handoff note: the findings, the changes, and the open questions, in at most 300 words.
The footer shows `Writing the handoff note…` for a few seconds, and `Ctrl+C` stops it.
While the note is written, the widget shows `writing handoff`.
A message that you send in the side chat or in the main thread waits in its input box, with a warning, because the note would miss it.
Commands such as `/side` still work.
The overlay then closes.

What happens next depends on the editor of the side chat:

| Editor | Main agent | What happens |
| --- | --- | --- |
| Holds an instruction, for example "Fix this in the parser" | Idle | The instruction and the note go to the main agent as one message, and the main agent starts at once. |
| Holds an instruction | Running | The message steers the run: the main agent reads it before its next model call. Until then, pi shows it under `Steering:`, and `Option+Up` (`Alt+Up`) takes it back to the editor. |
| Empty | Idle | The note waits for your next message in the main thread, and the footer of pi shows `Bring back waits: <title>`. |
| Empty | Running | Nothing happens. The overlay asks for an instruction. |

The main agent gets the note instead of the whole side chat, so its context gets the findings, not the conversation.
Each bring back costs one model call of the side chat model, at the thinking effort `low`.
See [Bring back](docs/how-it-works.md#bring-back) for the other conditions.

## Side chat changes

A side chat does not tell the main agent what you asked.
It tells the main agent which files it changed with `edit` or `write`, so that the main agent does not work from an old copy.

- **A change note.** When a side chat run ends, the main agent gets a note with the changed files. An idle main agent gets the note with your next message, so the note never starts a run.
- **A stop on stale writes.** The main agent's first `edit` or `write` of such a file is stopped, with the reason that it must read the file again.

See [Side chat changes](docs/how-it-works.md#side-chat-changes) for the details.

## Limitations

- **Interactive mode only.** In RPC, JSON, and print mode, the commands only show a warning.
- **Each first question costs a full read.** The side chat has other tools than the main session, so the provider cannot reuse the prompt cache of the main session. The first run reads the whole conversation at full price.
- **No cache warming.** A side chat does not keep its prompt cache warm while it waits, whatever your `cacheWarming` setting says. A question after the provider's cache expires reads the whole conversation at full price again.
- **`bash` changes are not tracked.** When the reviewer allows `npm install`, `sed -i`, or `git checkout`, the main agent gets no note and no stop for the files that change.
- **The reviewer adds time and cost.** Each high-risk call waits for one model call, which took about 1 to 3 seconds in the test runs.
- **A small model can misread the main thread.** In tests of [pi-recap](https://github.com/Lazco-Corporation/pi-recap), small models sometimes reported a finished step as open. A side chat on a cheap model can describe the state of the main thread wrongly.
- **No tools from other extensions.** Besides its MCP tools, the side chat has no tools from extensions, for example no subagents and no todo list.
- **No main session approvals for MCP calls.** The side chat does not load the main session's other extensions, so a permission extension there does not check the side chat's MCP calls. Only the reviewer checks them.
- **No sign-in from a side chat.** The side chat has no screen of its own for a server's sign-in or approval prompt. Sign in to a server in the main session first.

## Contributing

To report a bug or ask a question, open an issue on [GitHub](https://github.com/Lazco-Corporation/pi-side-chat/issues).
The build, test, and release steps are in [AGENTS.md](AGENTS.md).

## License

[AGPL-3.0-or-later](LICENSE)
