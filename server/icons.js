// Task and project icons: real Lucide names only, picked to match the work.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ICON_DIR = fileURLToPath(new URL('../node_modules/lucide/dist/esm/icons/', import.meta.url));

// Every icon Lucide ships, so a made-up name never reaches the UI.
let ICON_SET = null;
try {
  ICON_SET = new Set(readdirSync(ICON_DIR).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)));
} catch {
  ICON_SET = null; // lucide not installed: fall back to a name-shape check
}

export function isIcon(name) {
  if (typeof name !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return false;
  return ICON_SET ? ICON_SET.has(name) : true;
}

// First match wins, so more specific topics come first.
const RULES = [
  [/\b(bugs?|fix(es|ing)?|crash(es)?|errors?|broken|regressions?|hotfix)\b/, 'bug'],
  [/\b(tests?|specs?|e2e|coverage|unit test|playwright|vitest|jest)\b/, 'flask-conical'],
  [/\b(deploy(ment)?|release|publish|ship|rollout)\b/, 'rocket'],
  [/\b(pr|prs|pull requests?|merge|branch|rebase|commits?)\b|#\d+/, 'git-pull-request'],
  [/\b(terraform|aws|vpc|gcp|azure|infra(structure)?|cloud|kubernetes|k8s|docker|helm)\b/, 'cloud'],
  [/\b(auth|login|logout|security|permissions?|secrets?|password|oauth|token)\b/, 'shield'],
  [/\b(database|sql|schema|migrations?|db|postgres|sqlite|redis)\b/, 'database'],
  [/\b(api|endpoints?|server|backend|webhooks?|routes?)\b/, 'server'],
  [/\b(perf|performance|speed|optimi[sz]e|slow|latency|cache)\b/, 'gauge'],
  [/\b(ideas?|brainstorm|proposals?|explore)\b/, 'lightbulb'],
  [/\b(3d|outfits?|characters?|avatars?|skins?)\b/, 'shirt'],
  [/\b(images?|screenshots?|pictures?|photos?|loading screens?|art|paint(ed)?|illustrations?|icons?)\b/, 'image'],
  [/\b(maps?|levels?|scenes?|bridge|world)\b/, 'map'],
  [/\b(docs?|readme|documentation|write-?up|guide|changelog)\b/, 'book-open'],
  [/\b(charts?|dashboards?|analytics|metrics|usage|stats)\b/, 'chart-column'],
  [/\b(dates?|days?|calendar|schedules?|cron|timeline)\b/, 'calendar'],
  [/\b(ui|ux|modal|layout|css|styles?|styling|design|colou?rs?|theme|highlight)\b/, 'palette'],
  [/\b(voice|audio|speech|mic|dictation|sound)\b/, 'mic'],
  [/\b(chat|messages?|composer|inbox|notifications?)\b/, 'message-square'],
  [/\b(search|filter|find)\b/, 'search'],
  [/\b(mobile|phone|ios|android|responsive)\b/, 'smartphone'],
  [/\b(i18n|translat(e|ion)|locali[sz]ation|languages?)\b/, 'languages'],
  [/\b(models?|effort|settings?|config(uration)?|preferences?|options?)\b/, 'settings'],
  [/\b(refactor|cleanup|clean up|rename|lint|format)\b/, 'wrench'],
  [/\b(scripts?|cli|commands?|terminal|shell)\b/, 'square-terminal'],
  [/\b(packages?|dependenc(y|ies)|upgrade|bump)\b/, 'package'],
];

const DEFAULT = 'square-terminal';

// The title says what the task is; the prompt is a fallback.
export function inferIcon(title = '', prompt = '') {
  for (const text of [title, prompt]) {
    const t = String(text).toLowerCase();
    for (const [re, icon] of RULES) if (re.test(t) && isIcon(icon)) return icon;
  }
  return DEFAULT;
}

export function pickIcon(requested, title, prompt) {
  return isIcon(requested) ? requested : inferIcon(title, prompt);
}

// A short list the coordinator can choose from, all known to exist.
export const SUGGESTED = [...new Set(RULES.map(([, i]) => i))].filter(isIcon).join(', ');
