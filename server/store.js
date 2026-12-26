// JSON-file persistence. Small, single-user, no database needed.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), 'data');
const FILE = join(DATA_DIR, 'state.json');

const DEFAULT_SETTINGS = {
  model: '',                       // '' = Claude Code default
  taskPermissionMode: 'bypassPermissions', // default | acceptEdits | bypassPermissions | plan
  coordinatorCwd: process.cwd(),
  autoForward: 'on',                // 'on': coordinator reacts to task updates by itself
};

function empty() {
  return { settings: { ...DEFAULT_SETTINGS }, projects: [], threads: {} };
}

export const state = load();

function load() {
  if (!existsSync(FILE)) return seed(empty());
  try {
    const s = JSON.parse(readFileSync(FILE, 'utf8'));
    s.settings = { ...DEFAULT_SETTINGS, ...s.settings };
    // Any turn that was running when the server died is gone now.
    for (const t of Object.values(s.threads)) {
      if (t.status === 'working') t.status = 'interrupted';
      t.queue = [];
    }
    return seed(s);
  } catch (err) {
    console.error('Could not read state, starting fresh:', err.message);
    return seed(empty());
  }
}

function seed(s) {
  if (!s.threads.coordinator) {
    s.threads.coordinator = newThread({ id: 'coordinator', kind: 'coordinator', title: 'Coordinator' });
  }
  return s;
}

export function newThread(fields) {
  return {
    id: fields.id || randomUUID(),
    kind: 'task',
    title: 'Untitled',
    projectId: null,
    status: 'idle', // idle | queued | working | needs_review | done | failed | interrupted
    sessionId: randomUUID(),
    started: false,
    messages: [],
    queue: [],
    costUsd: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...fields,
  };
}

let timer = null;
export function save() {
  clearTimeout(timer);
  timer = setTimeout(flush, 200);
}

export function flush() {
  mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, FILE);
}

// Thread list without the (possibly long) message history.
export function summary() {
  const threads = Object.values(state.threads).map(({ messages, queue, ...rest }) => ({
    ...rest,
    queued: queue.length,
    lastText: [...messages].reverse().find((m) => m.type === 'text')?.text?.slice(0, 160) || '',
  }));
  return { settings: state.settings, projects: state.projects, threads };
}
