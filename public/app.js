// Vanilla JS client. Talks to the Node server over JSON + Server-Sent Events.
const $ = (sel, root = document) => root.querySelector(sel);

const app = {
  summary: { settings: {}, projects: [], threads: [] },
  currentId: 'coordinator',
  thread: null, // full thread currently open
  filter: '',
  closed: new Set(JSON.parse(localStorage.getItem('closedProjects') || '[]')),
};

const PALETTE = ['#2dd4bf', '#fb7185', '#a78bfa', '#60a5fa', '#a3e635', '#fb923c', '#f472b6', '#facc15', '#38bdf8', '#34d399'];
const PROJECT_ICONS = ['box', 'package', 'container', 'archive', 'hexagon', 'component'];
const TOOL_ICONS = {
  Bash: 'terminal', Read: 'file-text', Edit: 'file-pen-line', MultiEdit: 'file-pen-line', Write: 'file-plus',
  Glob: 'folder-search', Grep: 'search', WebFetch: 'globe', WebSearch: 'globe', Task: 'bot', Agent: 'bot',
  TodoWrite: 'list-todo', NotebookEdit: 'notebook-pen',
};

// ---------- helpers ----------

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Swap <i data-lucide> placeholders for SVGs. Lucide's own createIcons() also re-renders every
// SVG it drew before (they keep data-lucide), which made each click redraw the whole page.
// Here only <i> placeholders are touched, and each icon is built once, then cloned.
const svgCache = new Map();

function icons(root = document) {
  const L = window.lucide;
  if (!L) return;
  for (const node of root.querySelectorAll('i[data-lucide]')) {
    const name = node.getAttribute('data-lucide');
    let base = svgCache.get(name);
    if (!base) {
      const def = L.icons[name.replace(/(^|-)([a-z0-9])/g, (_, __, c) => c.toUpperCase())];
      if (!def) { node.remove(); continue; }
      base = L.createElement(def);
      svgCache.set(name, base);
    }
    const svg = base.cloneNode(true);
    svg.setAttribute('class', `lucide lucide-${name}${node.className ? ' ' + node.className : ''}`);
    svg.setAttribute('aria-hidden', 'true');
    for (const attr of ['style', 'id', 'title']) if (node.hasAttribute(attr)) svg.setAttribute(attr, node.getAttribute(attr));
    node.replaceWith(svg);
  }
}

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style') node.style.cssText = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const k of kids) if (k != null && k !== false) node.append(k);
  return node;
}

const icon = (name) => el('i', { 'data-lucide': name });

function hash(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

function validIcon(name) {
  if (!name || !window.lucide) return false;
  const pascal = name.replace(/(^|-)([a-z0-9])/g, (_, __, c) => c.toUpperCase());
  return pascal in window.lucide.icons;
}

function projectOf(t) { return app.summary.projects.find((p) => p.id === t?.projectId); }
function colorOf(project) { return project ? PALETTE[hash(project.id) % PALETTE.length] : 'var(--amber)'; }
function projectIcon(p) { return validIcon(p.icon) ? p.icon : PROJECT_ICONS[hash(p.id) % PROJECT_ICONS.length]; }
function taskIcon(t) {
  if (t.kind === 'coordinator') return 'ship-wheel';
  // The server picks a fitting icon; never guess a random one here.
  return validIcon(t.icon) ? t.icon : 'square-terminal';
}
function threadById(id) { return app.summary.threads.find((t) => t.id === id); }

function tile(iconName, color, cls = '') {
  return el('span', { class: `tile ${cls}`, style: `--c:${color}` }, icon(iconName));
}

function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// Short status shown on the right of a row, Box Yard style.
function rowMeta(t) {
  switch (t.status) {
    case 'working': return ['working', 'working'];
    case 'queued': return ['queued', 'queued'];
    case 'needs_review': return ['review', 'review'];
    case 'failed': return ['failed', 'failed'];
    case 'interrupted': return ['stopped', 'failed'];
    case 'done': return [ago(t.updatedAt), ''];
    default: return ['', ''];
  }
}

const isWaiting = (t) => t.kind === 'task' && ['needs_review', 'failed', 'interrupted'].includes(t.status);

// ---------- in-app dialogs (instead of alert / confirm / prompt) ----------

// One dialog for all three. Resolves true/false (confirm), the text or null (prompt), or true (alert).
function uiDialog({ title, message = '', icon = 'circle-question-mark', tone = '', okText = 'OK', cancelText = 'Cancel', input = null }) {
  return new Promise((resolve) => {
    const dlg = $('#dlg-ui');
    const form = $('form', dlg);
    const inp = $('#ui-input');
    const err = $('#ui-error');
    const head = $('#ui-icon');
    const setIcon = (name) => { head.replaceChildren(el('i', { 'data-lucide': name })); icons(head); };

    dlg.className = `dialog ui-dialog ${tone}`;
    $('#ui-title').textContent = title;
    $('#ui-msg').textContent = message;
    $('#ui-msg').hidden = !message;
    setIcon(icon);
    $('#ui-ok').textContent = okText;
    $('#ui-ok').className = `btn ${tone === 'danger' ? 'danger-solid' : 'primary'}`;
    $('#ui-cancel').textContent = cancelText || '';
    $('#ui-cancel').hidden = !cancelText;
    err.hidden = true;
    inp.hidden = !input;
    if (input) {
      inp.value = input.value || '';
      inp.placeholder = input.placeholder || '';
      inp.oninput = () => { err.hidden = true; input.onInput?.(inp.value.trim(), setIcon); };
      input.onInput?.(inp.value.trim(), setIcon);
    }

    form.onsubmit = (e) => {
      if (e.submitter?.value === 'cancel' || !input?.validate) return;
      const problem = input.validate(inp.value.trim());
      if (problem) { e.preventDefault(); err.textContent = problem; err.hidden = false; inp.focus(); }
    };
    dlg.onclick = (e) => { if (e.target === dlg) dlg.close('cancel'); }; // click outside
    dlg.onclose = () => {
      const ok = dlg.returnValue === 'ok';
      resolve(input ? (ok ? inp.value.trim() : null) : ok);
    };

    dlg.returnValue = '';
    dlg.showModal();
    (input ? inp : $('#ui-ok')).focus();
    if (input) inp.select();
  });
}

const uiAlert = (message, title = 'Something went wrong') =>
  uiDialog({ title, message, icon: 'triangle-exclamation-point', tone: 'warn', cancelText: null });
const uiConfirm = (opts) => uiDialog(opts);
const uiPrompt = ({ value, placeholder, validate, onInput, ...opts }) =>
  uiDialog({ ...opts, input: { value, placeholder, validate, onInput } });

// ---------- boot ----------

async function boot() {
  bindUi();
  bindComposerTools();
  await refreshSummary();
  await openThread(location.hash.slice(3) || 'coordinator');
  connectEvents();
  setInterval(tick, 1000);
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', scheduleRefresh);
  es.addEventListener('open', scheduleRefresh);
  es.addEventListener('reset', (e) => {
    if (JSON.parse(e.data).threadId === app.currentId) openThread(app.currentId);
  });
  es.addEventListener('message', (e) => {
    const { threadId, message } = JSON.parse(e.data);
    if (threadId !== app.currentId || !app.thread) return;
    app.thread.messages.push(message);
    appendMessage(message);
  });
  es.addEventListener('message_update', (e) => {
    const { threadId, message } = JSON.parse(e.data);
    if (threadId !== app.currentId || !app.thread) return;
    const i = app.thread.messages.findIndex((m) => m.id === message.id);
    if (i >= 0) app.thread.messages[i] = message;
    const node = document.getElementById(`m-${message.id}`);
    if (node) { node.replaceWith(renderMessage(message)); icons(); }
  });
}

// Several state events in a row (a task finishing, the coordinator reacting) become one refresh.
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshSummary, 50);
}

async function refreshSummary() {
  app.summary = await api('GET', '/api/state');
  const cur = threadById(app.currentId);
  const changed = app.thread && cur && app.thread.status !== cur.status;
  if (app.thread && cur) app.thread.status = cur.status;
  renderSidebar();
  renderHead();
  // Status flips show or retire quick-reply buttons and the working line.
  if (changed) rerender(); else updateThinking();
}

async function openThread(id) {
  try {
    app.thread = await api('GET', `/api/threads/${id}`);
  } catch {
    id = 'coordinator';
    app.thread = await api('GET', '/api/threads/coordinator');
  }
  app.currentId = id;
  history.replaceState(null, '', id === 'coordinator' ? '#' : `#/t/${id}`);
  closeMenu();
  closePop();
  loadPrs();
  renderSidebar();
  renderHead();
  renderMessages();
  if (matchMedia('(max-width: 800px)').matches) $('#app').classList.add('collapsed');
  $('#input').focus();
}

// ---------- sidebar ----------

function renderSidebar() {
  const { projects, threads } = app.summary;
  const coord = threadById('coordinator');
  const q = app.filter.toLowerCase();
  const match = (t) => !q || t.title.toLowerCase().includes(q);

  $('#nav-coordinator').classList.toggle('active', app.currentId === 'coordinator');
  const cm = $('#coord-meta');
  const [ct, cc] = coord ? rowMeta(coord) : ['', ''];
  cm.textContent = coord?.status === 'done' ? '' : ct;
  cm.className = `meta ${cc}`;

  // Waiting on you
  const waiting = threads.filter(isWaiting).filter(match).sort((a, b) => b.updatedAt - a.updatedAt);
  $('#waiting').hidden = !waiting.length;
  $('#waiting-count').textContent = waiting.length;
  $('#waiting-list').replaceChildren(...waiting.map((t) => taskRow(t, { showProject: true })));

  // Projects
  const list = $('#project-list');
  list.replaceChildren();
  if (!projects.length) list.append(el('div', { class: 'empty-hint' }, 'No projects yet. Add a folder with +, or ask the coordinator.'));
  for (const p of projects) {
    const tasks = threads.filter((t) => t.projectId === p.id && match(t)).sort(byActivity);
    if (q && !tasks.length) continue;
    const color = colorOf(p);
    const closed = app.closed.has(p.id) && !q;
    const head = el('button', { class: 'project-head', title: p.path },
      el('i', { 'data-lucide': 'chevron-down', class: 'chev' }),
      tile(projectIcon(p), color),
      el('span', { class: 'label' }, p.name),
      el('span', { class: 'icon-btn', title: 'New task', role: 'button', onclick: (e) => { e.stopPropagation(); openTaskDialog(p.id); } }, icon('plus')),
      el('span', { class: 'icon-btn', title: 'Remove project', role: 'button', onclick: (e) => { e.stopPropagation(); removeProject(p); } }, icon('x')));
    head.onclick = () => toggleProject(p.id);
    const box = el('div', { class: 'tasks' });
    if (!tasks.length) box.append(el('div', { class: 'empty-hint' }, 'No tasks yet'));
    for (const t of tasks) box.append(taskRow(t));
    list.append(el('div', { class: `project${closed ? ' closed' : ''}` }, head, box));
  }
  icons();
}

// Running first, then waiting, then idle, then done; newest first inside each.
function byActivity(a, b) {
  const rank = (t) => ({ working: 0, queued: 0, needs_review: 1, failed: 1, interrupted: 1, idle: 2, done: 3 }[t.status] ?? 2);
  return rank(a) - rank(b) || b.createdAt - a.createdAt;
}

function taskRow(t, { showProject = false } = {}) {
  const p = projectOf(t);
  const color = colorOf(p);
  const [metaText, metaCls] = rowMeta(t);
  const ic = tile(taskIcon(t), color);
  if (t.status === 'needs_review') ic.append(el('span', { class: 'ping' }));

  const text = el('span', { class: 'text' }, el('div', { class: 'label' }, t.title));
  if (showProject && p) text.append(el('div', { class: 'sub', style: `--c:${color}` }, el('span', { class: 'sq' }), p.name));

  // Done rows show "23m ✓" side by side; other rows swap the status for ✓ on hover.
  const check = el('span', {
    class: `icon-btn check ${t.status === 'done' ? 'inline' : 'hover'}`, role: 'button',
    title: t.status === 'done' ? 'Reopen' : 'Mark done',
    onclick: (e) => { e.stopPropagation(); api('POST', `/api/threads/${t.id}/status`, { status: t.status === 'done' ? 'idle' : 'done' }); },
  }, icon('check'));

  return el('button', {
    class: `row${t.id === app.currentId ? ' active' : ''}${t.status === 'done' ? ' done' : ''}`,
    title: t.title,
    onclick: () => openThread(t.id),
  }, ic, text, el('span', { class: `meta ${metaCls}` }, metaText), t.status === 'working' ? null : check);
}

function toggleProject(id) {
  app.closed.has(id) ? app.closed.delete(id) : app.closed.add(id);
  localStorage.setItem('closedProjects', JSON.stringify([...app.closed]));
  renderSidebar();
}

async function removeProject(p) {
  const ok = await uiConfirm({
    title: `Remove ${p.name}?`, icon: 'folder-x', tone: 'danger', okText: 'Remove',
    message: 'The project and its tasks leave this list. Files on disk are not touched.',
  });
  if (!ok) return;
  try { await api('DELETE', `/api/projects/${p.id}`); } catch (e) { uiAlert(e.message); }
}

// ---------- header ----------

function renderHead() {
  const t = threadById(app.currentId);
  if (!t) return;
  const isCoord = t.kind === 'coordinator';
  const color = isCoord ? 'var(--amber)' : colorOf(projectOf(t));

  $('#thread-title').textContent = t.title;
  $('#thread-icon').replaceChildren(icon(taskIcon(t)));
  $('#thread-icon').style.color = color;
  $('#composer-icon').replaceChildren(icon(taskIcon(t)));
  $('#composer-icon').style.color = color;

  const [label, cls] = rowMeta(t);
  const st = $('#thread-status');
  st.textContent = t.status === 'done' ? 'done' : label + (t.queued ? ` · ${t.queued} queued` : '');
  st.className = `status-text ${t.status === 'done' ? 'done' : cls}`;

  const running = t.status === 'working';
  $('#btn-stop').hidden = !running;
  $('#input').placeholder = isCoord ? 'Ask the Coordinator...' : running ? 'Message queues until this turn ends...' : `Reply to ${t.title}...`;
  document.title = `${t.title} · Orchestration Agent`;
  updateComposerTools();
  icons();
}

function openMenu() {
  const t = threadById(app.currentId);
  const menu = $('#thread-menu');
  const item = (iconName, text, fn, cls = '') => el('button', { class: cls, onclick: () => { closeMenu(); fn(); } }, icon(iconName), text);
  const items = [];
  if (t.kind === 'coordinator') {
    items.push(item('message-square-plus', 'New conversation', async () => {
      const ok = await uiConfirm({
        title: 'Start a new conversation?', icon: 'message-square-plus', okText: 'Start new',
        message: 'The Coordinator chat is cleared and a fresh Claude session starts. Tasks are kept.',
      });
      if (ok) await api('POST', '/api/threads/coordinator/reset').catch((e) => uiAlert(e.message));
    }));
    items.push(item('settings', 'Settings', openSettings));
  } else {
    const p = projectOf(t);
    if (p) items.push(el('div', { class: 'menu-info' }, p.path));
    if (t.status === 'working') items.push(item('square', 'Stop', stopCurrent));
    items.push(item('shapes', 'Change icon', async () => {
      const name = await uiPrompt({
        title: 'Change icon', icon: taskIcon(t), okText: 'Save', value: t.icon || '', placeholder: 'map, bug, rocket...',
        message: 'Type any Lucide icon name. Browse them at lucide.dev/icons.',
        onInput: (v, setIcon) => setIcon(validIcon(v) ? v : 'circle-question-mark'),
        validate: (v) => (!v ? 'Enter an icon name.' : validIcon(v) ? null : `"${v}" is not a Lucide icon.`),
      });
      if (name) await api('PATCH', `/api/threads/${t.id}`, { icon: name }).catch((e) => uiAlert(e.message));
    }));
    items.push(t.status === 'done'
      ? item('rotate-ccw', 'Reopen', () => api('POST', `/api/threads/${t.id}/status`, { status: 'idle' }))
      : item('check', 'Mark done', () => api('POST', `/api/threads/${t.id}/status`, { status: 'done' })));
    items.push(item('trash', 'Delete task', async () => {
      const ok = await uiConfirm({
        title: 'Delete this task?', icon: 'trash', tone: 'danger', okText: 'Delete',
        message: `"${t.title}" and its transcript are deleted. Files the task changed stay as they are.`,
      });
      if (!ok) return;
      try { await api('DELETE', `/api/threads/${t.id}`); openThread('coordinator'); } catch (e) { uiAlert(e.message); }
    }, 'danger'));
  }
  menu.replaceChildren(...items);
  menu.hidden = false;
  icons();
}

function closeMenu() { $('#thread-menu').hidden = true; }

// ---------- messages ----------

const hiddenMsg = (m) => m.type === 'trigger';

// Turn the flat message list into render items: consecutive task replies fold into one "N updates" row.
function buildItems(msgs) {
  const items = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (hiddenMsg(m)) continue;
    if (m.type === 'reply') {
      const run = [m];
      let j = i + 1;
      for (; j < msgs.length; j++) {
        if (hiddenMsg(msgs[j])) continue;
        if (msgs[j].type !== 'reply') break;
        run.push(msgs[j]);
      }
      if (run.length > 1) { items.push({ group: run }); i = j - 1; continue; }
    }
    items.push({ m, index: i });
  }
  return items;
}

function renderMessages() {
  const box = $('#messages');
  box.replaceChildren();
  const msgs = app.thread?.messages || [];
  if (!msgs.length) box.append(welcome());
  for (const item of buildItems(msgs)) box.append(item.group ? renderUpdates(item.group) : renderMessage(item.m, item.index));
  icons();
  updateThinking();
}

// Re-render without losing the reader's place.
function rerender() {
  const s = $('#scroll');
  const near = nearBottom();
  const top = s.scrollTop;
  renderMessages();
  if (near) scrollDown(true); else s.scrollTop = top;
}

function appendMessage(m) {
  // Replies can join a group, and user messages retire old quick-reply buttons: redraw.
  if (m.type === 'reply' || m.role === 'user') return rerender();
  const box = $('#messages');
  $('.welcome', box)?.remove();
  const near = nearBottom();
  box.insertBefore(renderMessage(m, app.thread.messages.length - 1), $('.thinking', box));
  icons();
  if (near) scrollDown();
  else $('#btn-jump').hidden = false;
}

function welcome() {
  const t = threadById(app.currentId);
  const isCoord = app.currentId === 'coordinator';
  return el('div', { class: 'welcome' },
    tile(taskIcon(t || { kind: 'coordinator' }), isCoord ? 'var(--amber)' : colorOf(projectOf(t))),
    el('h2', {}, isCoord ? 'One chat, many Claude Code agents' : t?.title || 'Task'),
    el('p', {}, isCoord
      ? 'Tell the Coordinator what you want built. It plans the work and starts task agents in your project folders, each one its own Claude Code session.'
      : 'Send a message to start this task.'));
}

function renderMessage(m, index) {
  const wrap = el('div', { class: `msg ${m.role} t-${m.type}${m.queued ? ' queued' : ''}${m.cancelled ? ' cancelled' : ''}`, id: `m-${m.id}` });

  if (m.role === 'user') {
    if (m.queued) wrap.append(el('span', { class: 'tag' }, icon('clock'), 'Queued'));
    const bubble = el('div', { class: 'bubble' });
    if (m.context) {
      const p = app.summary.projects.find((x) => x.id === m.context.id);
      bubble.append(el('div', { class: 'bubble-ctx', style: `--c:${p ? colorOf(p) : 'var(--muted)'}` }, icon(p ? projectIcon(p) : 'folder'), m.context.name));
    }
    if (m.text) bubble.append(el('div', {}, m.text));
    if (m.attachments?.length) {
      bubble.append(el('div', { class: 'bubble-files' }, ...m.attachments.map((a) =>
        el('span', { class: 'att', title: a.path }, icon(a.type?.startsWith('image/') ? 'image' : 'file'), el('span', { class: 'att-name' }, a.name)))));
    }
    wrap.append(bubble);
  } else if (m.type === 'text') {
    const { text, choices } = splitChoices(m.text);
    const md = el('div', { class: 'md' });
    md.innerHTML = markdown(text);
    wrap.append(md);
    if (choices.length && isOpenQuestion(index)) {
      wrap.append(el('div', { class: 'chips' }, ...choices.map((c) => el('button', { class: 'chip', onclick: () => sendText(c) }, c))));
    }
  } else if (m.type === 'tool') {
    wrap.append(renderTool(m));
  } else if (m.type === 'result') {
    wrap.append(renderTurnMeta(m, index));
  } else if (m.type === 'action') {
    wrap.append(renderAction(m));
  } else if (m.type === 'reply') {
    wrap.append(renderReply(m));
  } else if (m.type === 'error') {
    wrap.append(el('div', { class: 'error' }, icon('triangle-exclamation-point'), el('span', {}, m.text)));
  }
  return wrap;
}

// Quick replies stay clickable only on the latest answer, before anyone replied.
function isOpenQuestion(index) {
  const msgs = app.thread?.messages || [];
  if (app.thread?.status === 'working') return false;
  for (let i = index + 1; i < msgs.length; i++) {
    if (msgs[i].role === 'user' || (msgs[i].role === 'assistant' && msgs[i].type === 'text')) return false;
  }
  return true;
}

function renderTurnMeta(m, index) {
  const msgs = app.thread?.messages || [];
  let trigger = null;
  for (let i = index - 1; i >= 0; i--) if (msgs[i].role === 'user') { trigger = msgs[i]; break; }

  const meta = el('div', { class: 'turn-meta' });
  if (trigger?.type === 'trigger' && trigger.from?.length) {
    const from = el('span', { class: 'from' }, icon('corner-left-up'), 'from:');
    trigger.from.forEach((id, k) => { if (k) from.append(','); from.append(taskLink(id)); });
    meta.append(from);
  }
  if (m.isError) meta.append(el('span', { class: 'err' }, icon('circle-exclamation-point'), 'ended with an error'));
  if (m.durationMs) meta.append(el('span', {}, icon('timer'), `${(m.durationMs / 1000).toFixed(1)} s`));
  return meta;
}

function taskLink(threadId, fallback) {
  const t = threadById(threadId);
  if (!t) return el('span', {}, fallback || 'deleted task');
  return el('a', { class: 'link', onclick: () => openThread(t.id) }, t.title);
}

function renderAction(m) {
  const t = threadById(m.threadId);
  const line = el('div', { class: 'action-line' });
  if (t) {
    line.append(tile(taskIcon(t), colorOf(projectOf(t)), 'sm'), el('span', { class: 'what' }, verb(m.text)), taskLink(t.id));
  } else {
    line.append(tile(m.icon || 'zap', 'var(--amber)', 'sm'), el('span', { class: 'what' }, m.text));
  }
  return line;
}

const verb = (text) => (/^Started/.test(text) ? 'Started' : /^Messaged/.test(text) ? 'Messaged' : text);

function renderReply(m) {
  const t = threadById(m.threadId);
  const head = el('div', { class: 'reply-head' },
    t ? tile(taskIcon(t), colorOf(projectOf(t)), 'sm') : tile('bot', 'var(--muted)', 'sm'),
    taskLink(m.threadId),
    el('span', {}, m.isError ? 'failed' : 'replied'));
  const body = el('div', { class: 'reply-body md' });
  body.innerHTML = markdown(splitChoices(m.text).text);
  return el('div', { class: `reply${m.isError ? ' failed' : ''}`, id: `m-${m.id}` }, head, body);
}

// "3 updates · Title A, Title B ..." row that expands to the replies.
function renderUpdates(group) {
  const threads = group.map((m) => threadById(m.threadId));
  const unique = [...new Map(threads.filter(Boolean).map((t) => [t.id, t])).values()];
  const stack = el('span', { class: 'tile-stack' }, ...unique.slice(0, 3).map((t) => tile(taskIcon(t), colorOf(projectOf(t)), 'xs')));
  const failed = group.filter((m) => m.isError).length;
  return el('details', { class: 'msg updates' },
    el('summary', {},
      stack,
      el('span', { class: 'count' }, `${group.length} updates`),
      failed ? el('span', { class: 'failed-count' }, `${failed} failed`) : null,
      el('span', { class: 'titles' }, '· ' + unique.map((t) => t.title).join(', ')),
      el('i', { 'data-lucide': 'chevron-right', class: 'chev' })),
    el('div', { class: 'updates-body' }, ...group.map(renderReply)));
}

function renderTool(m) {
  const done = 'output' in m;
  const det = el('details', { class: 'tool' },
    el('summary', {},
      icon(TOOL_ICONS[m.name] || (m.name.startsWith('mcp__') ? 'plug' : 'wrench')),
      el('span', { class: 'name' }, m.name),
      el('span', { class: 'arg' }, toolArg(m)),
      el('span', { class: `state ${!done ? 'pending' : m.isError ? 'err' : 'ok'}` }, icon(!done ? 'loader' : m.isError ? 'circle-x' : 'check'))),
    el('pre', {}, JSON.stringify(m.input, null, 2)));
  if (done && m.output) det.append(el('pre', {}, m.output));
  return det;
}

function toolArg(m) {
  const i = m.input || {};
  return i.command || i.file_path || i.pattern || i.url || i.query || i.description || i.prompt || '';
}

// "Working..." line with a live timer since the turn started.
function updateThinking() {
  const box = $('#messages');
  const on = app.thread?.status === 'working';
  let cur = $('.thinking', box);
  if (on && !cur) {
    cur = el('div', { class: 'msg thinking' }, icon('loader'), el('span', {}, 'Working'), el('span', { class: 'elapsed' }));
    box.append(cur);
    icons();
    if (nearBottom(300)) scrollDown();
  } else if (!on && cur) cur.remove();
  tick();
}

function tick() {
  const e = $('.thinking .elapsed');
  if (!e || !app.thread) return;
  const start = [...app.thread.messages].reverse().find((m) => m.role === 'user' && !m.queued)?.ts;
  if (start) e.textContent = `${Math.round((Date.now() - start) / 1000)} s`;
}

const nearBottom = (px = 140) => { const s = $('#scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < px; };

function scrollDown(instant) {
  const s = $('#scroll');
  s.scrollTo({ top: s.scrollHeight, behavior: instant ? 'instant' : 'smooth' });
  $('#btn-jump').hidden = true;
}

// ---------- markdown (escape first, then format) ----------

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const FENCE_RE = /^```(\w*)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;

// Pull a trailing ```choices ["A","B"]``` block out of a reply.
function splitChoices(text) {
  let choices = [];
  const out = text.replace(/^```choices[^\n]*\n([\s\S]*?)^```[ \t]*$/m, (_, body) => {
    try {
      const arr = JSON.parse(body);
      if (Array.isArray(arr)) choices = arr.filter((c) => typeof c === 'string' && c.trim()).slice(0, 4);
    } catch { /* leave choices empty */ }
    return '';
  });
  return { text: out.trim(), choices };
}

// Coordinator action blocks show as one compact line instead of raw JSON.
function actionBlockHtml(lang, code) {
  let label = '';
  try {
    const a = JSON.parse(code.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    label = escapeHtml(a.title || a.name || (a.text || '').slice(0, 80));
  } catch { label = 'invalid JSON'; }
  const ic = { task: 'list-plus', project: 'folder-plus', message: 'send' }[lang];
  return `<div class="action-block"><i data-lucide="${ic}"></i><span class="kind">${lang}</span><span>${label}</span></div>`;
}

function inlineMd(s, put) {
  return s
    .replace(/\[([^\]]+)\]\((task:[\w-]+|https?:\/\/[^)\s]+)\)/g, (_, label, href) => {
      if (href.startsWith('task:')) {
        const t = threadById(href.slice(5));
        if (!t) return label;
        return put(`<span class="task-ref"><i data-lucide="${taskIcon(t)}" style="color:${colorOf(projectOf(t))}"></i><a class="link" data-task="${t.id}">${label}</a></span>`);
      }
      return put(`<a class="link" href="${href}" target="_blank" rel="noopener">${label}</a><i data-lucide="arrow-up-right" class="ext"></i>`);
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
}

function markdown(src) {
  const stash = [];
  const put = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  const PH = /^\u0000\d+\u0000$/;

  let s = escapeHtml(src).replace(FENCE_RE, (_, lang, code) => {
    code = code.replace(/\n$/, '');
    if (['task', 'project', 'message'].includes(lang)) return '\n' + put(actionBlockHtml(lang, code)) + '\n';
    const head = lang ? `<div class="lang">${lang}</div>` : '';
    return '\n' + put(`<pre>${head}<code>${code}</code></pre>`) + '\n';
  });
  s = s.replace(/`([^`\n]+)`/g, (_, c) => put(`<code>${c}</code>`));
  const inline = (t) => inlineMd(t, put);

  const lines = s.split('\n');
  const out = [];
  let para = [];
  const lists = []; // stack of 'ul' | 'ol'
  const flushPara = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const closeLists = (depth = 0) => { while (lists.length > depth) out.push(`</${lists.pop()}>`); };
  const flush = () => { flushPara(); closeLists(); };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    let m;

    if (!trimmed) { flush(); continue; }
    if (PH.test(trimmed)) { flush(); out.push(trimmed); continue; }
    if ((m = trimmed.match(/^(#{1,6})\s+(.*)$/))) { flush(); out.push(`<h4>${inline(m[2])}</h4>`); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flush(); out.push('<hr>'); continue; }

    // table: header row, then a |---|---| row
    if (trimmed.startsWith('|') && /^\|?\s*:?-{2,}/.test(lines[i + 1]?.trim() || '')) {
      flush();
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      let html = `<table><thead><tr>${cells(line).map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) html += `<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join('')}</tr>`;
      i--;
      out.push(`<div class="table-wrap">${html}</tbody></table></div>`);
      continue;
    }

    if ((m = trimmed.match(/^&gt;\s?(.*)$/))) {
      flush();
      const quote = [m[1]];
      while (i + 1 < lines.length && (m = lines[i + 1].trim().match(/^&gt;\s?(.*)$/))) { quote.push(m[1]); i++; }
      out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`);
      continue;
    }

    if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
      flushPara();
      const depth = Math.min(Math.floor(m[1].replace(/\t/g, '  ').length / 2), 3);
      const type = /\d/.test(m[2]) ? 'ol' : 'ul';
      closeLists(depth + 1);
      if (lists.length === depth + 1 && lists[depth] !== type) closeLists(depth);
      while (lists.length < depth + 1) { lists.push(type); out.push(`<${type}>`); }
      out.push(`<li>${inline(m[3])}</li>`);
      continue;
    }

    // indented continuation of a list item
    if (lists.length && /^\s{2,}/.test(line) && out.at(-1)?.endsWith('</li>')) {
      out[out.length - 1] = out.at(-1).slice(0, -5) + ' ' + inline(trimmed) + '</li>';
      continue;
    }

    // a line that is only **Bold** reads as a section label
    if (/^\*\*[^*]+\*\*:?$/.test(trimmed)) { flush(); out.push(`<p class="lead">${inline(trimmed)}</p>`); continue; }

    closeLists();
    para.push(trimmed);
  }
  flush();

  let html = out.join('');
  for (let k = 0; k < 3 && html.includes('\u0000'); k++) html = html.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[n]);
  return html;
}

// ---------- composer tools ----------

const draft = { attachments: [], contextProjectId: null };
const MODELS = [
  ['', 'Default', 'Use the model from Settings'],
  ['fable', 'Fable', 'Most capable'],
  ['opus', 'Opus', 'Strong all-rounder'],
  ['sonnet', 'Sonnet', 'Fast and capable'],
  ['haiku', 'Haiku', 'Fastest, cheapest'],
];
const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

// ----- attachments -----

async function uploadFiles(files) {
  for (const file of files) {
    const item = { name: file.name || 'pasted-file', size: file.size, type: file.type, pending: true };
    draft.attachments.push(item);
    renderAttachments();
    try {
      const res = await fetch(`/api/uploads?name=${encodeURIComponent(item.name)}`, {
        method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || res.statusText);
      Object.assign(item, data, { pending: false });
    } catch (err) {
      draft.attachments.splice(draft.attachments.indexOf(item), 1);
      uiAlert(`Could not attach ${item.name}: ${err.message}`, 'Upload failed');
    }
    renderAttachments();
  }
}

function renderAttachments() {
  const row = $('#attach-row');
  const items = [];
  if (draft.contextProjectId) {
    const p = app.summary.projects.find((x) => x.id === draft.contextProjectId);
    if (p) {
      items.push(el('span', { class: 'att ctx', style: `--c:${colorOf(p)}` }, icon(projectIcon(p)), el('span', {}, p.name),
        el('button', { type: 'button', class: 'att-x', title: 'Remove', onclick: () => { draft.contextProjectId = null; renderAttachments(); updateComposerTools(); } }, icon('x'))));
    }
  }
  for (const a of draft.attachments) {
    items.push(el('span', { class: `att${a.pending ? ' pending' : ''}` },
      icon(a.pending ? 'loader' : a.type?.startsWith('image/') ? 'image' : 'file'),
      el('span', { class: 'att-name' }, a.name),
      el('span', { class: 'att-size' }, fmtSize(a.size || 0)),
      el('button', { type: 'button', class: 'att-x', title: 'Remove', onclick: () => { draft.attachments.splice(draft.attachments.indexOf(a), 1); renderAttachments(); } }, icon('x'))));
  }
  row.replaceChildren(...items);
  row.hidden = !items.length;
  icons(row);
}

// ----- popover -----

let popAnchor = null;

function openPop(anchor, ...content) {
  const pop = $('#pop');
  if (popAnchor === anchor && !pop.hidden) return closePop();
  popAnchor = anchor;
  pop.replaceChildren(...content);
  pop.hidden = false;
  const form = $('#composer').getBoundingClientRect();
  const btn = anchor.getBoundingClientRect();
  pop.style.left = `${Math.max(0, btn.left - form.left - 6)}px`;
  icons(pop);
}

function closePop() {
  $('#pop').hidden = true;
  popAnchor = null;
}

const popItem = (iconNode, label, sub, active, onclick) =>
  el('button', { type: 'button', class: `pop-item${active ? ' active' : ''}`, onclick },
    iconNode, el('span', { class: 'pop-text' }, el('span', {}, label), sub ? el('span', { class: 'pop-sub' }, sub) : null),
    active ? icon('check') : null);

function openContextPop() {
  const t = threadById(app.currentId);
  if (t?.kind === 'task') {
    const p = projectOf(t);
    return openPop($('#btn-context'),
      el('div', { class: 'pop-title' }, 'This task works in'),
      p ? popItem(tile(projectIcon(p), colorOf(p), 'sm'), p.name, p.path, true, closePop) : el('div', { class: 'pop-empty' }, 'Project was removed'));
  }
  const { projects } = app.summary;
  const items = [el('div', { class: 'pop-title' }, 'This message is about')];
  if (!projects.length) items.push(el('div', { class: 'pop-empty' }, 'No projects yet'));
  for (const p of projects) {
    items.push(popItem(tile(projectIcon(p), colorOf(p), 'sm'), p.name, p.path, draft.contextProjectId === p.id, () => {
      draft.contextProjectId = draft.contextProjectId === p.id ? null : p.id;
      closePop(); renderAttachments(); updateComposerTools(); $('#input').focus();
    }));
  }
  openPop($('#btn-context'), ...items);
}

function openModelPop() {
  const t = threadById(app.currentId);
  const save = async (fields) => {
    try { await api('PATCH', `/api/threads/${t.id}`, fields); } catch (e) { uiAlert(e.message); }
  };
  const custom = el('input', { class: 'pop-input', placeholder: 'Other model name, then Enter', value: MODELS.some(([v]) => v === (t.model || '')) ? '' : t.model || '' });
  custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save({ model: custom.value.trim() }); closePop(); } });

  const effortRow = el('div', { class: 'effort-row' }, ...EFFORTS.map((v) =>
    el('button', { type: 'button', class: `effort${(t.effort || '') === v ? ' active' : ''}`, onclick: () => { save({ effort: v }); closePop(); } }, v || 'default')));

  openPop($('#btn-model'),
    el('div', { class: 'pop-title' }, `Model for ${t.kind === 'coordinator' ? 'the Coordinator' : 'this task'}`),
    ...MODELS.map(([v, label, sub]) => popItem(icon('brain'), label, sub, (t.model || '') === v, () => { save({ model: v }); closePop(); })),
    custom,
    el('div', { class: 'pop-title' }, 'Effort'),
    effortRow);
}

// ----- voice -----

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null;

function toggleMic() {
  if (!Speech) {
    return openPop($('#btn-mic'), el('div', { class: 'pop-title' }, 'Voice input'),
      el('div', { class: 'pop-empty' }, "This browser doesn't support speech recognition. Open the app in Chrome, Edge or Safari to dictate."));
  }
  if (recog) { recog.stop(); return; }
  const input = $('#input');
  const base = input.value ? input.value.replace(/\s*$/, ' ') : '';
  recog = new Speech();
  recog.continuous = true;
  recog.interimResults = true;
  recog.lang = navigator.language || 'en-US';
  recog.onresult = (e) => {
    let text = '';
    for (const r of e.results) text += r[0].transcript;
    input.value = base + text;
    input.dispatchEvent(new Event('input'));
  };
  recog.onerror = (e) => {
    const why = {
      'not-allowed': 'Microphone access is blocked. Allow it in the address bar (site settings), then try again.',
      'service-not-allowed': 'Microphone access is blocked. Allow it in the address bar (site settings), then try again.',
      'audio-capture': 'No microphone was found.',
      network: 'Speech recognition needs an internet connection (the browser sends audio to its speech service).',
    }[e.error];
    if (why || (e.error !== 'aborted' && e.error !== 'no-speech')) uiAlert(why || e.error, 'Voice input');
  };
  recog.onend = () => { recog = null; $('#btn-mic').classList.remove('rec'); };
  recog.start();
  $('#btn-mic').classList.add('rec');
  input.focus();
}

// ----- pull requests -----

let prData = [];

async function loadPrs(fresh = false) {
  const forId = app.currentId;
  try {
    const data = await api('GET', `/api/prs?threadId=${forId}${fresh ? '&fresh' : ''}`);
    if (forId !== app.currentId) return;
    prData = data;
  } catch { prData = []; }
  const count = prData.reduce((n, r) => n + r.prs.length, 0);
  $('#prs-count').textContent = count || '';
  $('#btn-prs').hidden = !prData.length;
  if (popAnchor === $('#btn-prs')) { closePop(); openPrPop(); }
}

function openPrPop() {
  const items = [el('div', { class: 'pop-title' }, 'Open pull requests',
    el('button', { type: 'button', class: 'icon-btn pop-refresh', title: 'Refresh', onclick: () => loadPrs(true) }, icon('refresh-cw')))];
  for (const r of prData) {
    const p = app.summary.projects.find((x) => x.id === r.projectId);
    items.push(el('div', { class: 'pop-group' }, p ? tile(projectIcon(p), colorOf(p), 'xs') : null, r.projectName));
    if (r.error) items.push(el('div', { class: 'pop-empty' }, r.error));
    else if (!r.prs.length) items.push(el('div', { class: 'pop-empty' }, 'No open PRs'));
    for (const pr of r.prs) {
      items.push(el('a', { class: 'pop-item', href: pr.url, target: '_blank', rel: 'noopener' },
        icon(pr.isDraft ? 'git-pull-request-draft' : 'git-pull-request'),
        el('span', { class: 'pop-text' }, el('span', {}, `#${pr.number} ${pr.title}`), el('span', { class: 'pop-sub' }, pr.headRefName)),
        icon('arrow-up-right')));
    }
  }
  openPop($('#btn-prs'), ...items);
}

// ----- wiring -----

function updateComposerTools() {
  const t = threadById(app.currentId);
  if (!t) return;
  const isCoord = t.kind === 'coordinator';
  // Coordinator: pick a project per message. Task: show the project it works in.
  const taskProject = isCoord ? null : projectOf(t);
  $('#btn-context').title = isCoord ? 'About a project' : `Works in ${taskProject?.name || 'its project'}`;
  $('#context-label').textContent = taskProject ? taskProject.name : '';
  $('#btn-context').classList.toggle('on', !!draft.contextProjectId || !!taskProject);
  const label = [t.model, t.effort].filter(Boolean).join(' · ');
  $('#model-label').textContent = label;
  $('#btn-model').classList.toggle('on', !!label);
}

function bindComposerTools() {
  $('#btn-attach').onclick = () => $('#file-input').click();
  $('#file-input').onchange = (e) => { uploadFiles([...e.target.files]); e.target.value = ''; };
  $('#btn-context').onclick = openContextPop;
  $('#btn-model').onclick = openModelPop;
  $('#btn-prs').onclick = openPrPop;
  $('#btn-mic').onclick = toggleMic;
  if (!Speech) {
    $('#btn-mic').classList.add('unsupported');
    $('#btn-mic').title = 'Voice input needs Chrome, Edge or Safari';
  }

  $('#input').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); uploadFiles(files); }
  });
  const form = $('#composer');
  form.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); form.classList.add('drop'); } });
  form.addEventListener('dragleave', () => form.classList.remove('drop'));
  form.addEventListener('drop', (e) => {
    form.classList.remove('drop');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) { e.preventDefault(); uploadFiles(files); }
  });

  document.addEventListener('click', (e) => { if (!e.target.closest('#pop, .tool-btn')) closePop(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
  setInterval(() => loadPrs(), 60_000);
}

// ---------- ui bindings ----------

// Accepts plain text (quick replies) or a full composer payload.
async function sendText(textOrPayload) {
  const body = typeof textOrPayload === 'string' ? { text: textOrPayload } : textOrPayload;
  try {
    await api('POST', `/api/threads/${app.currentId}/messages`, body);
    scrollDown();
    return true;
  } catch (err) {
    uiAlert(err.message, 'Could not send');
    return false;
  }
}

function stopCurrent() {
  api('POST', `/api/threads/${app.currentId}/stop`).catch(() => {});
}

function toggleSidebar() {
  $('#app').classList.toggle('collapsed');
}

function openSearch() {
  $('#search-row').hidden = false;
  $('#search').focus();
  $('#search').select();
}

function openSettings() {
  const form = $('#form-settings');
  for (const [k, v] of Object.entries(app.summary.settings)) if (form.elements[k]) form.elements[k].value = v;
  $('#dlg-settings').showModal();
}

function openUsage() {
  const rows = app.summary.threads.filter((t) => t.costUsd).sort((a, b) => b.costUsd - a.costUsd);
  const total = rows.reduce((s, t) => s + t.costUsd, 0);
  const table = el('table', { class: 'usage' },
    el('tr', {}, el('th', {}, 'Thread'), el('th', {}, 'Project'), el('th', { class: 'num' }, 'Cost (USD)')),
    ...rows.map((t) => el('tr', {}, el('td', {}, t.title), el('td', {}, projectOf(t)?.name || '-'), el('td', { class: 'num' }, `$${t.costUsd.toFixed(4)}`))),
    el('tr', {}, el('td', {}, el('strong', {}, 'Total')), el('td', {}), el('td', { class: 'num' }, el('strong', {}, `$${total.toFixed(4)}`))));
  $('#usage-body').replaceChildren(rows.length ? table : el('p', { class: 'empty-hint' }, 'No usage yet.'));
  $('#dlg-usage').showModal();
}

function bindUi() {
  $('#nav-coordinator').onclick = () => openThread('coordinator');
  $('#btn-collapse').onclick = toggleSidebar;
  $('#btn-expand').onclick = toggleSidebar;
  $('#btn-search').onclick = () => ($('#search-row').hidden ? openSearch() : closeSearch());
  $('#search').addEventListener('input', (e) => { app.filter = e.target.value; renderSidebar(); });
  $('#search').addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSearch(); });
  if (localStorage.getItem('waitingClosed') === '1') $('#waiting').classList.add('closed');
  $('#waiting-toggle').onclick = () => {
    const closed = $('#waiting').classList.toggle('closed');
    localStorage.setItem('waitingClosed', closed ? '1' : '0');
  };
  bindSidebarResize();

  $('#thread-title-btn').onclick = (e) => { e.stopPropagation(); $('#thread-menu').hidden ? openMenu() : closeMenu(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) closeMenu(); });

  $('#scroll').addEventListener('scroll', () => { if (nearBottom()) $('#btn-jump').hidden = true; });
  $('#btn-jump').onclick = () => scrollDown();

  const input = $('#input');
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 260) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
  });
  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (draft.attachments.some((a) => a.pending)) return uiAlert('Wait for the attachments to finish uploading.', 'Still uploading');
    if (!text && !draft.attachments.length) return;
    recog?.stop();
    const payload = { text, attachments: draft.attachments, contextProjectId: draft.contextProjectId };
    input.value = '';
    autosize();
    if (await sendText(payload)) {
      draft.attachments = [];
      draft.contextProjectId = null;
      renderAttachments();
      updateComposerTools();
    } else input.value = text;
  });
  // Task links inside markdown.
  $('#messages').addEventListener('click', (e) => {
    const a = e.target.closest('[data-task]');
    if (a) { e.preventDefault(); openThread(a.dataset.task); }
  });
  $('#btn-stop').onclick = stopCurrent;

  $('#btn-add-project').onclick = () => { $('#form-project').reset(); hideErr('#form-project'); $('#dlg-project').showModal(); };
  submitDialog('#dlg-project', '#form-project', (f) => api('POST', '/api/projects', f));
  submitDialog('#dlg-task', '#form-task', async (f) => {
    const t = await api('POST', '/api/tasks', f);
    await refreshSummary();
    openThread(t.id);
  });
  $('#btn-settings').onclick = openSettings;
  submitDialog('#dlg-settings', '#form-settings', (f) => api('PATCH', '/api/settings', f));
  $('#btn-usage').onclick = openUsage;
  $('#btn-keys').onclick = () => $('#dlg-keys').showModal();

  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    if (document.querySelector('dialog[open]')) return;
    if (mod && e.key === 'k') { e.preventDefault(); openSearch(); }
    else if (mod && e.key === '.') { e.preventDefault(); openThread('coordinator'); }
    else if (e.key === '/' && !typing) { e.preventDefault(); input.focus(); }
    else if (e.key === 'Escape' && app.thread?.status === 'working' && document.activeElement === input) stopCurrent();
  });

  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(3) || 'coordinator';
    if (id !== app.currentId) openThread(id);
  });
}

// Drag the sidebar's right edge to resize it; the width is remembered.
function bindSidebarResize() {
  const root = document.documentElement;
  const saved = Number(localStorage.getItem('sidebarWidth'));
  if (saved) root.style.setProperty('--side-w', `${saved}px`);
  const handle = $('#side-resizer');
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const move = (ev) => {
      const w = Math.min(560, Math.max(260, ev.clientX));
      root.style.setProperty('--side-w', `${w}px`);
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing');
      localStorage.setItem('sidebarWidth', parseInt(getComputedStyle(root).getPropertyValue('--side-w'), 10) || 360);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
  });
  handle.addEventListener('dblclick', () => { root.style.removeProperty('--side-w'); localStorage.removeItem('sidebarWidth'); });
}

function closeSearch() {
  $('#search-row').hidden = true;
  $('#search').value = '';
  app.filter = '';
  renderSidebar();
}

function openTaskDialog(projectId) {
  const form = $('#form-task');
  form.reset();
  hideErr('#form-task');
  form.elements.projectId.value = projectId;
  $('#dlg-task').showModal();
}

function submitDialog(dlgSel, formSel, handler) {
  const form = $(formSel);
  form.addEventListener('submit', async (e) => {
    if (e.submitter?.value === 'cancel') return;
    e.preventDefault();
    try {
      await handler(Object.fromEntries(new FormData(form)));
      $(dlgSel).close();
    } catch (err) {
      const p = $('.form-error', form);
      if (p) { p.textContent = err.message; p.hidden = false; } else uiAlert(err.message);
    }
  });
}

function hideErr(formSel) {
  const p = $('.form-error', $(formSel));
  if (p) p.hidden = true;
}

boot();
