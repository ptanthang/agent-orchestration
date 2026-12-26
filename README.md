# Orchestration Agent

One chat that runs a yard of Claude Code agents. Inspired by [Box Yard](https://github.com/AgentSystemLabs/box-yard), built with plain HTML, CSS, JS and Node. The only agent backend is the local `claude` CLI.

## Contents

- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Coordinator actions](#coordinator-actions)
- [Configuration](#configuration)
- [Project layout](#project-layout)
- [Credits](#credits)

## Quick start

Requires Node 22+, pnpm, and a logged-in `claude` CLI.

```sh
pnpm install
pnpm start        # http://127.0.0.1:3000
pnpm dev          # restarts on server changes
```

1. Add a project (any folder on disk) from the sidebar, or ask the coordinator.
2. Tell the coordinator what you want. It plans and starts tasks.
3. Open a task to watch its tools and replies live, send follow-ups, stop it, or mark it done.

## How it works

```text
 Browser (public/)            Node server (server/)              claude CLI
 +---------------+  JSON    +-----------------------+  spawn   +----------------------+
 | sidebar, chat | -------> | index.js  (http, API) | -------> | claude -p            |
 |               | <------- | orchestrator.js       | <------- |  --output-format     |
 +---------------+   SSE    | store.js  (data/*.json)| stdout  |   stream-json        |
                            +-----------------------+          |  --session-id/resume |
                                                               +----------------------+
```

- Every thread (the coordinator and each task) owns one Claude Code session id. The first turn runs with `--session-id`, later turns with `--resume`.
- One `claude -p` process per turn. Its `stream-json` events become chat messages, pushed to the browser over Server-Sent Events.
- Messages sent while a turn runs are queued and delivered when it ends.
- The coordinator gets only read-only tools (`Read,Glob,Grep`) and runs in the coordinator folder. Task agents run in their project folder with the permission mode from Settings.
- State lives in `data/state.json`. Turns that were running when the server stopped show as "Interrupted".
- Composer tools:
  - Attach: click, paste or drop files (max 25 MB). They are saved in `data/uploads/` and listed by path in the prompt, and that folder is passed with `--add-dir`.
  - Project context (Coordinator only): tags a message with a project.
  - Model and effort per thread: passed as `--model` and `--effort`.
  - Voice: dictation through the browser's Web Speech API (Chrome, Safari).
  - Open PRs: from `gh pr list` in each project folder, cached for 60 s.

## Coordinator actions

The coordinator acts by writing fenced blocks in its reply. The server runs them after the turn:

````text
```project
{"name": "my-app", "path": "/abs/path"}
```
```task
{"project": "my-app", "title": "Add login", "prompt": "Full instructions..."}
```
```message
{"task": "<task id>", "text": "Follow-up..."}
```
````

When a task finishes a turn, its reply appears in the coordinator chat. Replies that arrive within 2 seconds of each other fold into one "N updates" row. With Settings > "Coordinator reacts to task updates" on (the default), they are also sent to the coordinator as one turn: it summarizes them and follows up if needed, and its reply shows "from: *task*". After 10 such turns in a row it pauses until you send a message, so a coordinator and a task cannot loop forever.

Agents can also write:

- `[Task title](task:<id>)`: a link to a task, shown with the task's icon.
- A trailing `choices` block such as `["Yes, do it", "Not yet"]`: clickable quick replies under the message.

## Configuration

| Env var      | Default     | Meaning                              |
|--------------|-------------|--------------------------------------|
| `PORT`       | `3000`      | HTTP port                            |
| `HOST`       | `127.0.0.1` | Bind address. Keep it local: the app runs code on your machine and has no login. |
| `CLAUDE_BIN` | `claude`    | Path to the Claude Code CLI          |
| `DATA_DIR`   | `./data`    | Where `state.json` is stored         |

In-app Settings: model (`--model`), task permission mode (`default`, `acceptEdits`, `plan`, `bypassPermissions`), coordinator working folder.

Headless note: in `-p` mode Claude Code cannot prompt you for approval, so tools not allowed by the permission mode are denied. The default is `bypassPermissions`, so agents never stop to ask. It also means a task can run any command on your machine. For tighter control, switch to `acceptEdits` and pre-allow commands in the project's `.claude/settings.json`.

## Project layout

```text
server/
  index.js         http server, routes, static files, /vendor/lucide.js
  orchestrator.js  threads, turns, queue, coordinator actions
  claude.js        spawns the claude CLI and parses stream-json
  store.js         JSON-file state
  events.js        Server-Sent Events
public/
  index.html  styles.css  app.js  favicon.svg
```

## Credits

Icons: [Lucide](https://lucide.dev) (ISC), the same set Box Yard uses, served from `node_modules/lucide`.
