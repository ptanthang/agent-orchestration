// Threads, turns and the coordinator's action protocol.
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { state, save, newThread } from './store.js';
import * as claude from './claude.js';
import { broadcast } from './events.js';
import { UPLOAD_DIR, isUpload } from './uploads.js';
import { isIcon, inferIcon, pickIcon, SUGGESTED } from './icons.js';

const MAX_TOOL_OUTPUT = 4000;

// Lucide icon names the coordinator may pick for projects and tasks.
const cleanIcon = (i) => (isIcon(i) ? i : null);

// Give older tasks (made before icons were checked) an icon that fits their title and prompt.
for (const t of Object.values(state.threads)) {
  if (t.kind !== 'task' || isIcon(t.icon)) continue;
  t.icon = inferIcon(t.title, t.messages.find((m) => m.role === 'user')?.text);
  save();
}

// ---------- projects ----------

export function addProject({ name, path, notes = '', icon }) {
  if (!path) throw httpError(400, 'path is required');
  const abs = resolve(path.replace(/^~(?=$|\/)/, process.env.HOME || '~'));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw httpError(400, `Not a folder: ${abs}`);
  const project = { id: randomUUID(), name: name?.trim() || abs.split('/').pop(), path: abs, notes, icon: cleanIcon(icon), createdAt: Date.now() };
  state.projects.push(project);
  save();
  broadcast('state');
  return project;
}

export function updateProject(id, fields) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) throw httpError(404, 'No such project');
  if (fields.name !== undefined) p.name = String(fields.name).trim() || p.name;
  if (fields.notes !== undefined) p.notes = String(fields.notes);
  save();
  broadcast('state');
  return p;
}

export function removeProject(id) {
  const tasks = Object.values(state.threads).filter((t) => t.projectId === id);
  if (tasks.some((t) => claude.isRunning(t.id))) throw httpError(409, 'Stop running tasks first');
  for (const t of tasks) delete state.threads[t.id];
  state.projects = state.projects.filter((p) => p.id !== id);
  save();
  broadcast('state');
}

function findProject(ref) {
  if (!ref) return null;
  const r = String(ref).toLowerCase();
  return state.projects.find((p) => p.id === ref || p.name.toLowerCase() === r) || null;
}

// ---------- tasks ----------

export function createTask({ projectId, title, prompt, icon, start = true }) {
  const project = findProject(projectId);
  if (!project) throw httpError(400, `Unknown project: ${projectId}`);
  const t = newThread({ kind: 'task', projectId: project.id, title: (title || prompt || 'Task').slice(0, 80), icon: pickIcon(icon, title, prompt) });
  state.threads[t.id] = t;
  save();
  broadcast('state');
  if (start && prompt) send(t.id, prompt);
  return t;
}

const STATUSES = ['idle', 'needs_review', 'done'];

export function setStatus(threadId, status) {
  if (!STATUSES.includes(status)) throw httpError(400, `status must be one of ${STATUSES.join(', ')}`);
  const t = getThread(threadId);
  t.status = status;
  touch(t);
  broadcast('state');
}

export function removeThread(threadId) {
  if (threadId === 'coordinator') throw httpError(400, 'Cannot delete the coordinator');
  if (claude.isRunning(threadId)) throw httpError(409, 'Stop the task first');
  getThread(threadId);
  delete state.threads[threadId];
  save();
  broadcast('state');
}

export function getThread(id) {
  const t = state.threads[id];
  if (!t) throw httpError(404, 'No such thread');
  return t;
}

// ---------- turns ----------

export function send(threadId, text, extra = {}) {
  const t = getThread(threadId);
  const { attachments = [], contextProjectId, ...rest } = extra;
  text = String(text || '').trim();
  const files = (Array.isArray(attachments) ? attachments : [])
    .filter((f) => f && isUpload(f.path))
    .map((f) => ({ name: String(f.name || '').slice(0, 120), path: f.path, size: Number(f.size) || 0, type: String(f.type || '') }));
  const ctx = contextProjectId ? state.projects.find((p) => p.id === contextProjectId) : null;
  if (!text && !files.length) throw httpError(400, 'Empty message');

  if (t.kind === 'coordinator' && rest.type !== 'trigger') t.autoChain = 0; // a human spoke
  const msg = pushMessage(t, {
    role: 'user', type: 'text', text, queued: claude.isRunning(t.id),
    ...(files.length ? { attachments: files } : {}),
    ...(ctx ? { context: { id: ctx.id, name: ctx.name } } : {}),
    ...rest,
  });
  const prompt = buildPrompt(text, files, ctx);
  if (msg.queued) {
    t.queue.push({ text: prompt, messageId: msg.id });
    touch(t);
    broadcast('state');
    return msg;
  }
  startTurn(t, prompt);
  return msg;
}

function buildPrompt(text, files, ctx) {
  let p = '';
  if (ctx) p += `[About project "${ctx.name}" (id: ${ctx.id}) at ${ctx.path}]\n\n`;
  p += text || 'See the attached files.';
  if (files.length) p += `\n\nAttached files (open them with the Read tool):\n${files.map((f) => `- ${f.path}`).join('\n')}`;
  return p;
}

const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];

// Per-thread model and effort override the global settings.
export function updateThread(id, fields) {
  const t = getThread(id);
  if (fields.icon !== undefined) {
    if (!isIcon(fields.icon)) throw httpError(400, `Not a Lucide icon: ${fields.icon}`);
    t.icon = fields.icon;
  }
  if (fields.model !== undefined) t.model = String(fields.model).trim().slice(0, 80);
  if (fields.effort !== undefined) {
    if (!EFFORTS.includes(fields.effort)) throw httpError(400, `effort must be one of ${EFFORTS.filter(Boolean).join(', ')}`);
    t.effort = fields.effort;
  }
  touch(t);
  broadcast('state');
  return { model: t.model, effort: t.effort };
}

export function stop(threadId) {
  const t = getThread(threadId);
  // Drop queued messages too, so stop means stop.
  for (const q of t.queue) {
    const m = t.messages.find((x) => x.id === q.messageId);
    if (m) { m.queued = false; m.cancelled = true; broadcast('message_update', { threadId: t.id, message: m }); }
  }
  t.queue = [];
  return claude.stop(threadId);
}

function startTurn(t, text) {
  const isCoord = t.kind === 'coordinator';
  const project = isCoord ? null : state.projects.find((p) => p.id === t.projectId);
  const cwd = isCoord ? state.settings.coordinatorCwd : project?.path;
  if (!cwd || !existsSync(cwd)) {
    pushMessage(t, { role: 'system', type: 'error', text: `Working folder missing: ${cwd}` });
    t.status = 'failed';
    broadcast('state');
    return;
  }

  t.status = 'working';
  touch(t);
  broadcast('state');

  const turnTexts = [];
  const toolMsgs = new Map();

  claude.runTurn({
    threadId: t.id,
    sessionId: t.sessionId,
    resume: t.started,
    prompt: text,
    cwd,
    model: t.model || state.settings.model,
    effort: t.effort || undefined,
    addDirs: existsSync(UPLOAD_DIR) ? [UPLOAD_DIR] : [],
    // Coordinator only has read-only tools, so skipping prompts is safe there.
    permissionMode: isCoord ? 'bypassPermissions' : state.settings.taskPermissionMode,
    // Coordinator plans and delegates; it only gets read-only tools.
    tools: isCoord ? 'Read,Glob,Grep' : undefined,
    appendSystemPrompt: isCoord ? coordinatorPrompt() : taskPrompt(project),
    onEvent(evt) {
      t.started = true;
      if (evt.type === 'assistant') {
        for (const block of evt.message?.content || []) {
          if (block.type === 'text' && block.text.trim()) {
            turnTexts.push(block.text);
            pushMessage(t, { role: 'assistant', type: 'text', text: block.text });
          } else if (block.type === 'tool_use') {
            const m = pushMessage(t, { role: 'assistant', type: 'tool', name: block.name, input: block.input });
            toolMsgs.set(block.id, m);
          }
        }
      } else if (evt.type === 'user') {
        for (const block of evt.message?.content || []) {
          if (block.type !== 'tool_result') continue;
          const m = toolMsgs.get(block.tool_use_id);
          if (!m) continue;
          m.output = toolOutput(block.content);
          m.isError = !!block.is_error;
          broadcast('message_update', { threadId: t.id, message: m });
        }
      } else if (evt.type === 'result') {
        t.costUsd += evt.total_cost_usd || 0;
        pushMessage(t, {
          role: 'system', type: 'result',
          isError: !!evt.is_error, durationMs: evt.duration_ms, costUsd: evt.total_cost_usd, numTurns: evt.num_turns,
        });
      }
      save();
    },
    onExit({ error }) {
      if (error) {
        pushMessage(t, { role: 'system', type: 'error', text: error });
        // A failed first turn leaves no session on disk; retry with --session-id next time.
        if (!t.messages.some((m) => m.role === 'assistant')) t.started = false;
      }
      t.status = error ? 'failed' : (isCoord ? 'idle' : 'needs_review');
      touch(t);

      if (isCoord && !error) runCoordinatorActions(turnTexts.join('\n'));
      if (!isCoord) notifyCoordinator(t, error, turnTexts.at(-1));

      const next = t.queue.shift();
      if (next) {
        const m = t.messages.find((x) => x.id === next.messageId);
        if (m) { m.queued = false; broadcast('message_update', { threadId: t.id, message: m }); }
        startTurn(t, next.text);
      } else {
        broadcast('state');
      }
    },
  });
}

function toolOutput(content) {
  const s = typeof content === 'string'
    ? content
    : (content || []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return s.length > MAX_TOOL_OUTPUT ? s.slice(0, MAX_TOOL_OUTPUT) + `\n... (${s.length - MAX_TOOL_OUTPUT} more chars)` : s;
}

function pushMessage(t, m) {
  const msg = { id: randomUUID(), ts: Date.now(), ...m };
  t.messages.push(msg);
  touch(t);
  broadcast('message', { threadId: t.id, message: msg });
  return msg;
}

function touch(t) {
  t.updatedAt = Date.now();
  save();
}

// ---------- coordinator ----------

function coordinatorPrompt() {
  const projects = state.projects.map((p) => `- ${p.name} (id: ${p.id}) at ${p.path}${p.notes ? `\n  notes: ${p.notes}` : ''}`).join('\n') || '(none yet)';
  const tasks = Object.values(state.threads).filter((t) => t.kind === 'task').map((t) => {
    const p = state.projects.find((x) => x.id === t.projectId);
    const last = [...t.messages].reverse().find((m) => m.role === 'assistant' && m.type === 'text');
    return `- "${t.title}" (id: ${t.id}) project=${p?.name} status=${t.status}${last ? `\n  last reply: ${last.text.slice(0, 300).replace(/\n/g, ' ')}` : ''}`;
  }).join('\n') || '(none yet)';

  return `You are the Coordinator of an orchestration platform that runs Claude Code agents.
You do not edit code yourself. You talk with the user, plan work, and delegate it to task agents.
Each task agent is its own Claude Code session working inside a project's folder.

To act, put one or more fenced blocks in your reply. The platform runs them after your turn.

Create a project (the folder must exist):
\`\`\`project
{"name": "my-app", "path": "/absolute/path/to/folder", "icon": "package"}
\`\`\`

Start a task in a project (prompt must be complete and self-contained; the agent sees nothing else):
\`\`\`task
{"project": "<project name or id>", "title": "Short title", "icon": "map", "prompt": "Full instructions..."}
\`\`\`

Send a follow-up message to an existing task:
\`\`\`message
{"task": "<task id>", "text": "..."}
\`\`\`

Always set "icon" to the Lucide icon that best matches what the task is about. Prefer one of: ${SUGGESTED}.
Write each block's JSON on a single line. Only emit a block when you intend the action. Split big work into focused, parallel tasks.
When you mention a task, link it as [Task title](task:<task id>).
When you ask the user a question with clear options, end your reply with up to 4 short answers they can click:
\`\`\`choices
["Yes, do it", "Not yet"]
\`\`\`
Format replies with short bold section labels and bullet lists. Keep replies short.

Current projects:
${projects}

Current tasks:
${tasks}`;
}

function taskPrompt(project) {
  return `You are a task agent run by an orchestration platform, working in ${project?.path}.
Finish the task end to end. When done, reply with a short summary of what changed and anything the user must check.
If you need a decision from the user, ask it and end your reply with up to 4 short clickable answers:
\`\`\`choices
["Option A", "Option B"]
\`\`\`${project?.notes ? `\n\nProject notes (rules for every agent):\n${project.notes}` : ''}`;
}

function runCoordinatorActions(text) {
  // Closing fence must be on its own line, so ``` inside a JSON string does not end the block.
  const re = /^```(task|project|message)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;
  const coord = state.threads.coordinator;
  for (const [, kind, body] of text.matchAll(re)) {
    try {
      const a = JSON.parse(body);
      if (kind === 'project') {
        const p = addProject(a);
        pushMessage(coord, { role: 'system', type: 'action', icon: 'folder-plus', text: `Added project ${p.name}` });
      } else if (kind === 'task') {
        const t = createTask({ projectId: a.project, title: a.title, prompt: a.prompt, icon: a.icon });
        pushMessage(coord, { role: 'system', type: 'action', icon: 'list-plus', text: `Started task "${t.title}"`, threadId: t.id });
      } else if (kind === 'message') {
        send(a.task, a.text);
        pushMessage(coord, { role: 'system', type: 'action', icon: 'send', text: `Messaged task`, threadId: a.task });
      }
    } catch (err) {
      pushMessage(coord, { role: 'system', type: 'error', text: `Could not run ${kind} action: ${err.message}` });
    }
  }
  broadcast('state');
}

function notifyCoordinator(t, error, reply) {
  const coord = state.threads.coordinator;
  const text = error ? `Failed: ${error.slice(0, 500)}` : (reply || 'Finished a turn.').slice(0, 4000);
  pushMessage(coord, { role: 'system', type: 'reply', threadId: t.id, isError: !!error, text });
  if (state.settings.autoForward !== 'off') queueUpdate(t, text, error);
}

// Task updates that land close together go to the coordinator as one turn.
let pendingUpdates = [];
let updateTimer = null;
const MAX_AUTO_CHAIN = 10; // stop runaway coordinator <-> task loops

function queueUpdate(t, text, error) {
  pendingUpdates.push({ id: t.id, title: t.title, status: error ? 'failed' : t.status, text });
  clearTimeout(updateTimer);
  updateTimer = setTimeout(flushUpdates, 2000);
}

function flushUpdates() {
  const updates = pendingUpdates;
  pendingUpdates = [];
  if (!updates.length) return;
  const coord = state.threads.coordinator;
  coord.autoChain = (coord.autoChain || 0) + 1;
  if (coord.autoChain > MAX_AUTO_CHAIN) {
    if (coord.autoChain === MAX_AUTO_CHAIN + 1) {
      pushMessage(coord, { role: 'system', type: 'error', text: `Paused automatic task updates after ${MAX_AUTO_CHAIN} in a row. Send a message to resume.` });
    }
    return;
  }
  const body = updates.map((u) => `### [${u.title}](task:${u.id}) (status: ${u.status})\n${u.text}`).join('\n\n');
  const prompt = `[Task updates, sent by the platform, not typed by the user]\n\n${body}\n\n` +
    'Tell the user what changed in a few lines, linking tasks as [title](task:<id>). ' +
    'Act only if something needs doing (a follow-up task, a message to a task). Do not message a task just to acknowledge it.';
  send('coordinator', prompt, { type: 'trigger', from: [...new Set(updates.map((u) => u.id))] });
}

export function resetThread(threadId) {
  const t = getThread(threadId);
  if (claude.isRunning(threadId)) throw httpError(409, 'Stop it first');
  t.sessionId = randomUUID();
  t.started = false;
  t.messages = [];
  t.status = 'idle';
  touch(t);
  broadcast('state');
  broadcast('reset', { threadId });
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
