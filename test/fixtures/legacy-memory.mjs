// Build v1.5 fixtures for the read-only compatibility suite. No project CLI.
import fs from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {memoryTemplates,validateMemory} from '../../skills/orca-pod/scripts/memory-format.mjs';
import {acquireMemoryLock} from '../../skills/orca-pod/scripts/memory-files.mjs';
import {collectCorpus,buildIndex,readIndex} from '../../skills/orca-pod/scripts/memory-index.mjs';
import {publishIndex} from '../../skills/orca-pod/scripts/memory-vectors.mjs';
const root=fs.realpathSync('.');
if(dirname(root)!==fs.realpathSync(tmpdir())||!basename(root).startsWith('pod search ')) throw Error('Temporary fixtures only');
for(const folder of ['records','deltas','.index']) fs.mkdirSync(join(root,'.orca-pod/memory',folder),{recursive:true});
if(process.argv[2]==='--init') {
  for(const [path,data] of memoryTemplates(new Date().toISOString())) fs.writeFileSync(join(root,path),data,{flag:'wx'});
} else {
  const lock=acquireMemoryLock(root);
  try {
    const dir=join(root,'.orca-pod/memory/records');
    for(const name of fs.readdirSync(dir)) if(/^\.orca-memory-\d+-[a-f0-9]{16}\.tmp$/.test(name)) fs.unlinkSync(join(dir,name));
    if(validateMemory(root).errors.length) throw Error('Malformed fixture');
    let prior;
    try {prior=readIndex(root);} catch {}
    const next=await publishIndex(root,buildIndex(collectCorpus(root),prior),prior);
    console.log(JSON.stringify({index:next.changed?'updated':'unchanged'}));
  } finally {lock.release();}
}
