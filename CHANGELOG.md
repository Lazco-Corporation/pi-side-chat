# Changelog

All releases of `@lazco/pi-side-chat` are in this file.
The newest release is at the top.

## [0.5.1] - 2026-12-22

### Fixed

- Bring back sends the full text of a large paste in the side chat input box.
  Before, the main thread and the handoff note got only the marker, such as `[paste #1 +12 lines]`.
- A side chat no longer keeps its own copy of the main conversation, in its file or in memory.
  With a 29 MB main session, a new side chat took 6 to 16 MB of memory instead of about 200 MB.
- A session starts faster with many saved side chats, because the cleanup reads only the first line of each side chat file.

### Changed

- Side chats never warm their prompt cache, whatever your `cacheWarming` setting says.
  In real use, most side chats got no further question, so the warming cost more than it saved.
- Side chat files that 0.5.0 or earlier saved keep their copy of the main conversation on disk.
  The extension reads only the side chat's own part of them.

## [0.5.0] - 2026-12-16

### Added

- A message that you send while the side chat runs shows under `Queued, goes after this run:` until the run takes it.
- `Ctrl+C` stops the run and puts the queued messages back in the input box, so they are not lost.
- While a side chat writes its handoff note, the widget shows `writing handoff`.

### Changed

- While a handoff note is written, a message that you send in the side chat or in the main thread stays in its input box, with a warning, because the note would miss it. Commands such as `/side` still work.
  When the main message has an image, only its text comes back to the input box.

## [0.4.0] - 2026-12-15

### Added

- A side chat can call the same MCP tools as the main session.
  It loads the MCP support of the main session: pi's built-in MCP, or an extension that replaces it, such as `pi-mcp-adapter`.
- Every MCP call of a side chat goes to the reviewer first, also a search or a read.
  The reviewer allows a read or a search that your question needs.
  It blocks a call that sends, changes, or deletes data, types or clicks in an app or a browser, or reads secrets, unless you asked for it.
- A side chat starts its own MCP servers, and they stop when you delete the side chat or when the main session ends.
- After a Bring back, a hint line under the reply says where the side chat's result went.

### Changed

- The widget and the `/side` list show the newest side chat first.
- `Ctrl+D` selects `No` first in the delete question, so a stray `Enter` does not delete a side chat.
- The overlay footer says `toggle thinking` and `toggle review effort`, because the keys step through the levels.

### Fixed

- The widget has a blank line only below it, so it is not split from the widget above it by two blank lines.

## [0.3.1] - 2026-12-11

### Changed

- The widget above the editor looks like the Todos and Agents widgets: a `●` heading in the accent color while a side chat runs, is reviewed, or has a new reply, and a dim `○` heading when all are idle.
- The widget lists the side chats as a tree, and an idle side chat has no `idle` label. The `/side` list still shows every state.
- The widget has a blank line above and below it, so it does not touch the widget above it or the editor.

### Fixed

- `Ctrl+D` asks "Delete this side chat?" over the overlay. Before, the question was under the overlay, where you could not see it.
- When the main thread asks you something while a side chat is open, for example a tool approval from another extension, the side chat steps aside until you answer. Before, the question was under the overlay, and `Enter` in the side chat answered it without you seeing it.

## [0.3.0] - 2026-12-06

### Added

- A reviewer model checks each side chat call that can clash with the main agent or cannot be undone, before it runs: git state changes, dependency changes, files that `bash` rewrites, deletes, moves, process kills, pushes, publishes, deploys, and system commands.
- The reviewer reads your side chat messages and what the main agent does, and blocks a call that you did not ask for. A blocked call shows `⊘ … blocked` with the reason.
- `Ctrl+R` steps through the reviewer's thinking effort, and `Alt+R` chooses the reviewer model. Both are saved in `~/.pi/agent/side-chat.json`.
- `Ctrl+S` on the main screen opens side chats, the same as `/side`.
- The overlay has a multi-line editor that is always open, with mouse selection in the transcript and the editor.
- `Ctrl+B` with an instruction in the editor sends the instruction and a handoff note to the main agent at once. An idle main agent starts a run, and a running main agent gets the message before its next model call.

### Changed

- Every other side chat call runs at once, also in the first run.
- The overlay keys changed: `Esc` or `Ctrl+S` closes the overlay and leaves a run going, `Ctrl+C` clears the editor or stops the run, `Ctrl+B` brings back, `Ctrl+L` chooses the model, `Shift+Tab` steps the thinking level, `Ctrl+X` copies the newest reply, and `Ctrl+D` deletes the side chat.
- The widget shows `reviewing` instead of `waits for approval`.
- Bring back sends a handoff note that the side chat model writes, instead of the whole side chat. `Ctrl+C` stops the note while it is written.

### Fixed

- The `/side` list shows each side chat's state in the same color as the widget, for example `running` in the accent color and `idle` dimmed.

### Removed

- The approval of each `bash`, `edit`, and `write` call, the `ask` and `auto` modes, and the `p` key.
- The one-letter keys of the overlay's browse mode.

## [0.2.2] - 2026-11-14

### Changed

- The session file of a side chat has the title of the side chat as its name, so pi's own session tools show it by its question, not by the name of the main session.

### Docs

- The README is a public product page, with a demo GIF, a 60-second demo video, and screenshots of the overlay, an approval, and the side chat list.
- The pi package manifest has a demo video and an image.

## [0.2.1] - 2026-11-12

### Fixed

- A side chat that failed to start, for example because its file could not be written, tries again with the next message instead of failing every message after it.

## [0.2.0] - 2026-11-12

### Added

- `b` in a side chat brings it back: the main thread gets its questions and replies with the next message that you send there.
- `m` chooses a model for the side chat from a list that you can filter, and `t` steps through its thinking levels, without changing the main session.
- Several side chats can run at once. `/side` alone lists them, and `q` closes the overlay while a side chat keeps running.
- A widget above the editor shows each side chat as running, waiting for approval, with a new reply, or idle, and the footer says when one waits for approval.
- Side chats of a saved main session are saved too, and come back when the main session starts again.
- Side chat files whose main session file is gone are deleted at session start.

## [0.1.0] - 2026-11-12

### Added

- `/side` and `/btw` open a side chat in an overlay, as an agent session of its own that does not interrupt the main agent.
- The side chat starts from the main conversation up to the last settled point, with a digest of the main activity since then.
- The side chat can use `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, and `main_thread_read`.
- The first run of a side chat asks before every `bash`, `edit`, and `write`.
  After that, `p` switches between `ask` and `auto`.
- When a side chat changes files with `edit` or `write`, the main agent gets a note that names them.
- The main agent's first `edit` or `write` of such a file is stopped until it reads the file again.

[0.5.1]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Lazco-Corporation/pi-side-chat/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Lazco-Corporation/pi-side-chat/releases/tag/v0.1.0
