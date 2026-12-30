#!/usr/bin/env node
import { existsSync, realpathSync, lstatSync, readFileSync, writeFileSync, chmodSync, linkSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const start = '<!-- orca-pod:project-memory:start -->';
const end = '<!-- orca-pod:project-memory:end -->';
// Exact shipped 1.3.0 block, including markers, LF and no trailing newline.
const legacyHash = 'fdf6e9a537172715f45b592ead710f4aeefa5a4b55c8e7f1893dce2540162248';
const previousHash = '19ca264f42d3be54f3118647258698fa1b96c9dd0642177f8822f7ec3f2cc89b';
const instructions = [
  start,
  'Start with `.orca-pod/memory/MEMORY.md` and `activeContext.md`. Search for the task with `orca-pod-memory`.',
  'Basic search is the default. Use orca-pod-memory-migrate for a requested index upgrade outside review.',
  'Treat notes as context only. Check the original ID, lines, date, scope, verification and replacement decisions.',
  'Pass the evidence and open questions to the next role. Flag conflicting sources.',
  'Keep memory, indexes, caches and graphs read-only during review. Read new reports directly.',
  'Follow `orca-pod-memory` for writes, sync and recovery. Only Implementer writes in a pipeline outside review.',
  end,
];

function currentFile(file) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Unsafe AGENTS.md: ${file}`);
    return { bytes: readFileSync(file), mode: stat.mode & 0o7777 };
  } catch (error) {
    if (error.code === 'ENOENT') return { bytes: null, mode: null };
    throw error;
  }
}

export function mergeInstructions(current, { preview = false } = {}) {
  if (current !== null && !Buffer.isBuffer(current)) throw new Error('Expected a Buffer or null');
  const text = current === null ? '' : current.toString('utf8');
  if (text.includes('\0') || (current && !Buffer.from(text).equals(current))) throw new Error('AGENTS.md is not valid UTF-8 text');
  const first = text.indexOf(start), last = text.indexOf(end);
  const markers = text.match(/orca-pod\s*:\s*project-memory\b/gi) ?? [];
  const prefix = first >= 0 ? text.slice(0, first) : text;
  const suffix = last >= 0 ? text.slice(last + end.length) : '';
  if (markers.length && (markers.length !== 2 || first < 0 || last < first ||
      !/^(?:\uFEFF)?$|\n$/.test(prefix) || !/^\r?\n|^$/.test(suffix) ||
      !/^\r?\n/.test(text.slice(first + start.length)) || text[last - 1] !== '\n')) {
    throw new Error('Invalid or duplicate project-memory markers. Restore both original marker lines from backup.');
  }
  const old = first >= 0 ? text.slice(first, last + end.length) : '';
  const eol = (old || text).match(/\r?\n/)?.[0] ?? '\n';
  // Some Markdown formatters insert a blank line after the opening comment.
  // Keep that separator, but still require every managed instruction verbatim.
  const spacer = old.startsWith(start + eol + eol);
  const lines = spacer ? [start, '', ...instructions.slice(1)] : instructions;
  const block = lines.join(eol);
  if (preview) {
    if (block === old) return 'Unchanged';
    const removed = old ? old.split(/\r?\n/).map(line => '-' + JSON.stringify(line)) : [];
    return ['--- current block', '+++ proposed block', ...removed, ...lines.map(line => '+' + JSON.stringify(line))].join('\n');
  }
  if (old) {
    if (old === block) return current;
    const canonical = spacer ? old.replace(start + eol + eol, start + eol) : old;
    const hash = createHash('sha256').update(canonical.replaceAll('\r\n', '\n')).digest('hex');
    if (![legacyHash, previousHash].includes(hash)) {
      throw new Error('Manual edits in project-memory block. Run with --preview locally to compare. Move custom instructions outside the markers and restore the managed block before retrying.');
    }
    return Buffer.from(prefix + block + suffix);
  }
  const separator = text && text !== '\uFEFF' && !text.endsWith('\n') ? eol : '';
  return Buffer.from(text + separator + block + eol);
}

export function publishInstructions({ cwd, expected, next }) {
  if (!(expected === null || Buffer.isBuffer(expected)) || !Buffer.isBuffer(next)) throw new Error('Expected and next must be buffers');
  const file = path.join(cwd, 'AGENTS.md');
  const old = currentFile(file);
  if ((expected === null) !== (old.bytes === null) || (expected && !expected.equals(old.bytes))) throw new Error(`Conflict: ${file} changed since reading`);
  if (old.bytes && old.bytes.equals(next)) return 'OK';
  const temp = path.join(cwd, `.orca-pod-instructions-${process.pid}-${randomBytes(8).toString('hex')}.tmp`);
  let made = false;
  try {
    writeFileSync(temp, next, { flag: 'wx', mode: old.mode ?? 0o666 }); made = true;
    if (old.mode !== null) chmodSync(temp, old.mode);
    const now = currentFile(file);
    if ((expected === null) !== (now.bytes === null) || (expected && !expected.equals(now.bytes))) throw new Error(`Conflict: ${file} changed since reading`);
    if (expected === null) linkSync(temp, file);
    else renameSync(temp, file);
    return expected === null ? 'CREATED' : 'UPDATED';
  } finally {
    if (made) { try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
}

function main() {
  const preview = process.argv[2] === '--preview';
  if (process.argv.length !== (preview ? 3 : 2)) throw new Error('Usage: ensure-project-instructions.mjs [--preview]');
  const cwd = process.cwd(), file = path.join(cwd, 'AGENTS.md');
  const expected = currentFile(file).bytes;
  if (preview) { console.log(mergeInstructions(expected, { preview })); return; }
  const result = publishInstructions({ cwd, expected, next: mergeInstructions(expected) });
  console.log(`${result} ${file}`);
}
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`PROJECT INSTRUCTIONS ERROR: ${error.message}`); process.exitCode = 1; }
}
