// The only agent backend: the local `claude` CLI in headless print mode.
// One process per turn. First turn uses --session-id, later turns --resume,
// so every thread keeps one continuous Claude Code session.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const running = new Map(); // threadId -> child process

export function isRunning(threadId) {
  return running.has(threadId);
}

export function stop(threadId) {
  const child = running.get(threadId);
  if (!child) return false;
  child.kill('SIGINT');
  setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 5000).unref();
  return true;
}

/**
 * Run one turn.
 * opts: { threadId, sessionId, resume, prompt, cwd, model, permissionMode,
 *         tools, appendSystemPrompt, onEvent(evt), onExit({code, result}) }
 */
export function runTurn(opts) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  args.push(opts.resume ? '--resume' : '--session-id', opts.sessionId);
  if (opts.model) args.push('--model', opts.model);
  if (opts.effort) args.push('--effort', opts.effort);
  if (opts.addDirs?.length) args.push('--add-dir', ...opts.addDirs);
  if (opts.permissionMode && opts.permissionMode !== 'default') args.push('--permission-mode', opts.permissionMode);
  if (opts.tools) args.push('--tools', opts.tools);
  if (opts.appendSystemPrompt) args.push('--append-system-prompt', opts.appendSystemPrompt);

  const child = spawn(CLAUDE_BIN, args, {
    cwd: opts.cwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  running.set(opts.threadId, child);

  // Prompt goes over stdin so long text and leading dashes are safe.
  child.stdin.end(opts.prompt);

  let result = null;
  let stderr = '';
  // Set when --resume finds no session file (e.g. Claude Code cleaned up old sessions).
  let resumeMissing = false;

  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) return;
    let evt;
    try { evt = JSON.parse(line); } catch { return; }
    if (evt.type === 'result') result = evt;
    if (opts.resume && evt.startup_failure_reason === 'resume_target_not_found') { resumeMissing = true; return; }
    opts.onEvent?.(evt);
  });
  child.stderr.on('data', (d) => { stderr += d; });

  child.on('error', (err) => {
    running.delete(opts.threadId);
    opts.onExit?.({ code: -1, result, error: `Could not start "${CLAUDE_BIN}": ${err.message}` });
  });
  child.on('close', (code, signal) => {
    running.delete(opts.threadId);
    // Session is missing on disk: start it fresh under the same id.
    if (resumeMissing) return runTurn({ ...opts, resume: false });
    const error = code === 0 ? null : (signal ? `Stopped (${signal})` : stderr.trim().slice(-2000) || `claude exited with code ${code}`);
    opts.onExit?.({ code, result, error });
  });
}
