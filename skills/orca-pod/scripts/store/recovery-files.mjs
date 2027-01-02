// Service-owned paths only. IDs are always single opaque components, including
// when read back from disk. Refuse linked files and foreign owners before I/O.
import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { secureDir, digest, home } from './project.mjs';

export function check(value, code) {
  if (!value) throw Object.assign(new Error(code), {code: code.split(':')[0]});
}
export function opaque(id) {
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id), 'INVALID_IDENTIFIER');
  return id;
}
export function paths(ctx) {
  const id = opaque(ctx.projectId), root = home();
  const backups = join(root, 'backups', id);
  const registry = join(root, 'deletions', id);
  return {backups, registry, tail: join(backups,'tail'), db: join(ctx.dir,'memory.sqlite'),
    wiki: join(ctx.dir, 'wiki'), migration: join(ctx.dir, 'migration.json')};
}
export function stat(file, dir = false, missing = false) {
  const entry = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!entry && missing) return;
  check(entry && !entry.isSymbolicLink() && (dir ? entry.isDirectory() : entry.isFile() && entry.nlink === 1)
    && (!process.getuid || entry.uid === process.getuid()), 'UNSAFE_OR_MISSING_MANAGED_FILE');
  return entry;
}
export function mkdir(path) {
  secureDir(path);
  stat(path, true);
  return path;
}
export function flush(dir) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function read(file) {
  const before = stat(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const now = fs.fstatSync(fd);
    check(before.dev === now.dev && before.ino === now.ino, 'MANAGED_FILE_CHANGED');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
export function fileHash(file) {
  stat(file);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024);
    let n;
    while ((n = fs.readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0,n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
export function write(file, bytes) {
  const parent = dirname(file), tmp = join(parent, '.pending-' + randomUUID());
  stat(parent,true);
  try {
    fs.writeFileSync(tmp, bytes, {flag:'wx',mode:0o600,flush:true});
    stat(file,false,true);
    fs.renameSync(tmp,file);
    flush(parent);
  } finally { fs.rmSync(tmp, {force:true}); }
}
export function save(file, value) {
  write(file, JSON.stringify({value,sha256:digest(JSON.stringify(value))}));
}
export function load(file) {
  const {value,sha256} = JSON.parse(read(file));
  check(value && sha256 === digest(JSON.stringify(value)), 'INVALID_CHECKSUM');
  return value;
}
function pair(ctx, key) {
  const {registry,backups} = paths(ctx);
  return [registry,backups].map(dir => join(dir,key + '.json'));
}
// The newer witness wins only if it names the other witness as its direct
// predecessor. In particular a lost file does not reset a deletion barrier.
export function witness(ctx, key, initial = false) {
  const files = pair(ctx,key);
  if (initial && files.every(file => !stat(file,false,true))) return null;
  try {
    const [a,b] = files.map(file => load(file));
    check([a,b].every(v => v.projectId === ctx.projectId && v.key === key), 'WRONG_PROJECT');
    if (JSON.stringify(a) === JSON.stringify(b)) return a;
    const newer = a.serial > b.serial ? a : b, older = newer === a ? b : a;
    check(newer.serial === older.serial + 1 && newer.parent === digest(JSON.stringify(older)), 'BROKEN_CHAIN');
    save(files[older === a ? 0 : 1],newer);
    return newer;
  } catch {
    throw new Error(key === 'deletions' ? 'DELETION_REGISTRY_UNVERIFIED: isolated reconstruction only; deleted knowledge may return'
      : 'RECOVERY_WITNESS_UNVERIFIED: acknowledged event range unknown');
  }
}
export function update(ctx,key,prior,fields) {
  const value = {...prior,...fields,projectId:ctx.projectId,key,
    serial:(prior?.serial ?? 0)+1,parent:prior ? digest(JSON.stringify(prior)) : null};
  for (const file of pair(ctx,key)) save(file,value);
  return value;
}
export function initializeRegistry(ctx) {
  const {registry,backups,tail} = paths(ctx);
  mkdir(registry); mkdir(backups); mkdir(tail);
  return witness(ctx,'deletions',true) ?? update(ctx,'deletions',null,{revision:0,entries:[],sets:[]});
}
export function walk(root, prefix = '') {
  const files = [];
  stat(root,true);
  for (const name of fs.readdirSync(root).sort()) {
    check(name && !/[\\/:]/.test(name) && name !== '..' && name !== '.', 'UNSAFE_FILE_NAME');
    const file = join(root,name);
    if (fs.lstatSync(file).isDirectory()) files.push(...walk(file,prefix + name + '/'));
    else { stat(file); files.push(prefix + name); }
  }
  return files;
}
export function inventory(root) {
  return walk(root).filter(name=>name !== 'manifest.json').map(name => {
    const file = join(root,name);
    return {name,size:stat(file).size,sha256:fileHash(file)};
  });
}
export function verifyInventory(root, manifest) {
  check(JSON.stringify(manifest.files) === JSON.stringify(inventory(root)), 'BACKUP_CHECKSUM_MISMATCH');
}
export function syncTree(src,dest) {
  const entries = walk(src);
  for (const name of entries) {
    const input = join(src,name), target = join(dest,name);
    mkdir(dirname(target));
    for (let attempt=0;;attempt++) {
      const bytes = read(input);
      write(target,bytes);
      if (fileHash(input) === digest(bytes)) break;
      check(attempt < 2,'FILE_CHANGED_DURING_BACKUP');
    }
  }
  check(JSON.stringify(entries) === JSON.stringify(walk(src)), 'FILES_CHANGED_DURING_BACKUP');
}

// A copied-out Wiki page may be placed back after successful cleanup. Never
// silently discard potential manual edits or include it in a fresh backup.
export function staleExport(ctx,registry) {
  if (!registry.entries.length) return false;
  const {wiki}=paths(ctx);
  if (!stat(wiki,true,true)) return false;
  const ids=new Set(registry.entries.flatMap(entry=>entry.ids));
  return fs.readdirSync(wiki).some(name=>ids.has(name.slice(0,36)));
}
