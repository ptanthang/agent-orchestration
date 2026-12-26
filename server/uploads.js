// Files attached in the composer. Saved under data/uploads and passed to Claude by path.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, basename, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from './store.js';

export const UPLOAD_DIR = join(DATA_DIR, 'uploads');
export const MAX_UPLOAD = 25 * 1024 * 1024;

export function saveUpload(name, buffer, type = '') {
  const safe = basename(String(name || 'file')).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
  const dir = join(UPLOAD_DIR, randomUUID());
  mkdirSync(dir, { recursive: true });
  const path = join(dir, safe);
  writeFileSync(path, buffer);
  return { name: safe, path, size: buffer.length, type: String(type).slice(0, 100) };
}

// Only accept attachment paths that point inside the upload folder.
export function isUpload(path) {
  return typeof path === 'string' && resolve(path).startsWith(resolve(UPLOAD_DIR) + sep);
}
