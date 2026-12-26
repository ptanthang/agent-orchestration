// Open pull requests per project, read with the GitHub CLI (`gh`) already logged in on this machine.
import { execFile } from 'node:child_process';

const CACHE_MS = 60_000;
const cache = new Map(); // projectId -> { at, result }

function ghPrList(cwd) {
  return new Promise((resolve) => {
    execFile('gh', ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,url,headRefName,isDraft'],
      { cwd, timeout: 15_000 },
      (err, stdout, stderr) => {
        if (err) return resolve({ prs: [], error: (stderr || err.message).trim().split('\n')[0] });
        try { resolve({ prs: JSON.parse(stdout) }); } catch { resolve({ prs: [], error: 'Bad gh output' }); }
      });
  });
}

export async function listPrs(projects, { fresh = false } = {}) {
  const results = await Promise.all(projects.map(async (p) => {
    const hit = cache.get(p.id);
    if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.result;
    const r = await ghPrList(p.path);
    const result = { projectId: p.id, projectName: p.name, ...r };
    cache.set(p.id, { at: Date.now(), result });
    return result;
  }));
  return results;
}
