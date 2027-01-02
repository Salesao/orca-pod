// An account-local coordination file, containing only PIDs and byte counts.
// The project database and model are never opened in this transaction.
import fs from 'node:fs';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {localPath} from '../memory-files.mjs';

const MiB = 1048576;
function available() {
  let bytes = os.freemem();
  if (process.platform === 'darwin') {
    // macOS keeps inactive cache pages out of freemem().
    try {
      const report = execFileSync('/usr/bin/vm_stat', {encoding:'utf8',timeout:1000});
      const inactive = Number(/Pages inactive:\s+(\d+)/.exec(report)?.[1]);
      const page = Number(/page size of (\d+)/.exec(report)?.[1]);
      if (page && inactive) bytes += page * inactive;
    } catch { /* use the conservative value */ }
  }
  if (process.platform === 'linux') {
    try {
      const kb = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo','utf8'))?.[1];
      if (kb) bytes = Number(kb) * 1024;
      if (process.constrainedMemory?.()) bytes = Math.min(bytes,process.availableMemory());
    } catch { /* use freemem */ }
  }
  return bytes;
}

export function reserve(ramMiB) {
  const home = os.homedir();
  const folder = localPath(home,'.orca-pod',{kind:'directory',allowMissing:true});
  if (!fs.existsSync(folder)) fs.mkdirSync(folder,{mode:0o700});
  const filename = localPath(home,'.orca-pod/e5-leases.sqlite',{kind:'file',allowMissing:true});
  for (const suffix of ['-journal','-wal','-shm']) {
    localPath(home,'.orca-pod/e5-leases.sqlite'+suffix,{kind:'file',allowMissing:true});
  }
  if (fs.existsSync(filename) && fs.lstatSync(filename).nlink !== 1) throw new Error('Unsafe lease');
  const db = new DatabaseSync(join(folder,'e5-leases.sqlite'));
  const free = available();
  try {
    db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS leases(pid INTEGER PRIMARY KEY,bytes INTEGER NOT NULL)');
    let held = 0;
    for (const {pid,bytes} of db.prepare('SELECT * FROM leases').all()) {
      if (pid === process.pid) continue;
      try { process.kill(pid,0); }
      catch (e) {
        if (e.code === 'ESRCH') {
          db.prepare('DELETE FROM leases WHERE pid=?').run(pid);
          continue;
        }
      }
      held += bytes;
    }
    const bytes = ramMiB * MiB;
    if (held + bytes > os.totalmem()/3 || free < bytes + 128*MiB) throw new Error('E5 host resources exhausted');
    db.prepare('INSERT OR REPLACE INTO leases VALUES (?,?)').run(process.pid,bytes);
    db.exec('COMMIT');
  } catch (e) { db.close(); throw e; }
  return () => {
    try { db.prepare('DELETE FROM leases WHERE pid=?').run(process.pid); }
    catch { /* next reservation checks dead PIDs */ }
    finally { db.close(); }
  };
}
