# How pi-side-chat works

This page gives the rules behind the features in the [README](../README.md).

- [What the side chat reads](#what-the-side-chat-reads)
- [Bring back](#bring-back)
- [Side chat changes](#side-chat-changes)
- [Saved side chats](#saved-side-chats)

## What the side chat reads

The side chat starts from the main conversation, up to a settled point.

- While the main agent is idle, the side chat gets the whole branch.
- While the main agent runs, the side chat gets the branch up to the end of the last finished run. The entries of the run in progress can still change, so they are not copied.
- During the first run of a session, the side chat gets no conversation.

With the first question, the side chat also gets a note.
The note says that it is a side chat, that the main thread can still run in the same directory, and which tools it has.
The note also holds a digest of what the main thread did after the settled point: your messages, the agent's replies, its commands, and the files it changed.
The note is at most 8000 characters, and keeps the newest lines.

The `main_thread_read` tool reads the same digest again at any time, with the current state of the main agent.
With this tool, the side chat can follow a long main run.

The side chat uses the system prompt of the main session.
It starts with the model and the thinking level of the main session.
It loads no skills or context files of its own.
Its tools are `read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`, and `main_thread_read`, plus the MCP tools of the main session.

### MCP support

Of the main session's extensions, the side chat loads only the one that owns MCP.
Pi's rule decides which one that is: the extension that registers `/mcp`.

- When that is pi's built-in MCP, the side chat loads the built-in MCP, `codemode`, and `tool_search` extensions.
- When it is another extension, such as `pi-mcp-adapter`, the side chat loads the same extension file.
- When no extension registers `/mcp`, the side chat has no MCP tools.

The side chat uses the main session's project trust, so it reads the same project MCP servers.
When the side chat is deleted or the main session ends, the side chat's MCP extension gets `session_shutdown` and stops its servers. It gets at most 3 seconds.

## Bring back

Press `Ctrl+B` to give the main thread what the side chat found.
The text in the side chat's editor is the instruction for the main agent. It can be empty.

### The handoff note

The side chat model writes the note in one call without tools, at the thinking effort `low`.
It reads your questions and the side chat's replies, each cut to 4000 characters, and one line for each command and changed file.
This input is at most 20000 characters, keeps the newest part, and leaves out the conversation that the side chat got from the main thread.
The note has at most 300 words and 6000 characters, under the headings Findings, Changes, and Open questions.
With an instruction, the note focuses on it.

`Ctrl+C` stops the note, and nothing goes to the main thread.
When the call fails, the overlay shows why, and the instruction stays in the editor.

### Where the note goes

- **With an instruction**, the instruction and the note go as one user message, with pi's `steer` delivery. An idle main agent starts a run at once. A running main agent reads the message before its next model call.
- **Without an instruction**, the note goes with the next message that you send in the main thread. Until then, the footer of pi shows `Bring back waits: <title>`. The note shows in the chat after your message.

One message carries both parts, because pi's default steering mode delivers one queued message for each model call.

### When you can bring back

Bring back is available when all of these are true:

- The side chat is idle, and its newest reply ended normally.
- No handoff note of this side chat is being written.
- Without an instruction: the main agent is idle and has no queued message, and no other side chat waits to go back.

When Bring back is not available, the overlay says why.
Press `Ctrl+B` again in the same side chat to replace the waiting note with a new one.
A bring back with an instruction also removes a note of the same side chat that waits.

## Side chat changes

A side chat does not tell the main agent what you asked.
It tells the main agent which files it changed, so that the main agent does not work from an old copy.
Only `edit` and `write` calls are tracked, because their arguments name the file.
A `bash` call that writes files, such as `sed -i` or `> file`, is not tracked, so it goes to the [high-risk reviewer](../README.md#high-risk-review) first.

### The change note

When a side chat run ends and the run changed files, the main agent gets a note.
The note names the side chat and the files.

- A running main agent reads the note before its next model call.
- An idle main agent gets the note with your next message, so the note never starts a run.

The note also shows in the chat.

### The stop on stale writes

The main agent's first `edit` or `write` of a file that a side chat changed is stopped.
The reason that the main agent gets says that the file changed and that it must read the file again.
A `read` of the file, or that one stop, clears the stop.

## Saved side chats

When the main session is saved, each side chat is saved as a pi session file of its own:

```text
~/.pi/agent/side-chats/<main-session-id>/<side-chat-id>.jsonl
```

- **When the file is written.** The extension writes the file when the first message goes out. A side chat that never got a message leaves no file.
- **What the file holds.** The header names the main session file. After it come the marker and the side chat's own entries, with the model and thinking level that the side chat started with. The file holds no copy of the main conversation.
- **The inherited part.** The marker's parent is the main entry where the side chat started. In memory, the side chat shares the main session's entries up to that point and does not copy them. A side chat that comes back from its file gets them from the main session when its first new message goes out. Until then, it holds only its own entries.
- **Files from 0.5 and earlier.** They also hold a copy of the main conversation before the marker. The extension reads only the part from the marker on.
- **Coming back.** When the main session starts again, for example after `/resume` or `pi -c`, its side chats show in the `/side` list again, with their model and thinking level. A run that was in progress when pi stopped does not continue by itself.
- **Deleting.** In the overlay, `Ctrl+D` (when the input box is empty) and then Yes delete the file. The folder goes too when the file was the last one.
- **Cleanup.** At each session start, the extension deletes side chat files whose main session file is gone, and the folders that become empty. Pi writes a new main session file only after the first reply, so only files older than one hour are deleted.

With `--no-session`, side chats stay in memory and end with the session.
