import fs from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { localPath, readLocalFile, acquireMemoryLock } from '../memory-files.mjs';
import { validateMemory } from '../memory-format.mjs';
import { readSelection } from '../memory-model.mjs';
import { retiredFiles } from '../memory-vectors.mjs';
import { mergeInstructions } from '../../../orca-pod-setup/scripts/ensure-project-instructions.mjs';
import { digest, resolveProject } from './project.mjs';
import { check, stat, fileHash, read, save, load, mkdir, write } from './recovery-files.mjs';

const base = '.orca-pod/memory';
export function treeList(project) {
  const roots = project.commonDir ? execFileSync('git',['-C',project.root,'worktree','list','--porcelain','-z'],
    {encoding:'utf8',timeout:5000}).split('\0').filter(s=>s.startsWith('worktree ')).map(s=>s.slice(9)) : [project.root];
  const trees=[], unavailable=[];
  for (const root of roots) {
    try {
      const tree = resolveProject(root);
      check(tree.commonDir===project.commonDir && tree.root===fs.realpathSync(root),'WRONG_PROJECT');
      if (tree.legacy) trees.push(tree);
    } catch { unavailable.push(digest(root)); }
  }
  return {trees,unavailable};
}
export function readAgents(tree) {
  const file = localPath(tree.root,'AGENTS.md',{kind:'file',allowMissing:true});
  return stat(file,false,true) ? read(file) : null;
}
export function inspectTree(tree,preview=false) {
  const {root,treeId} = tree;
  const setting = readSelection(root);
  const old = readAgents(tree), proposed = mergeInstructions(old,{preview:true});
  let next,blocked=false;
  try { next = mergeInstructions(old); }
  catch(e) { if (!preview || !e.message.startsWith('Manual edits')) throw e; blocked=true; }
  const {pages,records,errors,warnings} = validateMemory(root);
  const issues = errors.filter(e=>e.path!==base+'/.index' || fs.existsSync(join(root,e.path)));
  check(!issues.length,'UNRECOGNIZED_LEGACY_MEMORY: repair using memory-lint before migration');
  const blockedSources=warnings.filter(w=>!w.missing);
  check(!blockedSources.length, 'LEGACY_SOURCE_UNAVAILABLE: '+blockedSources.length+' source(s) require inspection');
  const missingSources=warnings.map(w=>w.missing);
  const files = [];
  function include(path,kind,content) {
    const file = localPath(root,path,{kind:'file'}), st=stat(file);
    const sha256=fileHash(file);
    if (content !== undefined) check(sha256===digest(content),'SOURCE_CHANGED');
    files.push({path,kind,sha256,bytes:st.size,uid:st.uid});
  }
  for (const page of pages) include(page.path,'page',page.text);
  for (const record of records) include(base+'/records/'+record.taskId+'.json','record');
  const index = base+'/.index/index.json';
  let from = null;
  if (fs.existsSync(localPath(root,index,{kind:'file',allowMissing:true}))) {
    const bytes=readLocalFile(root,index), data=JSON.parse(bytes);
    check([1,2].includes(data.schemaVersion) && data.algorithmVersion===data.schemaVersion,'UNKNOWN_LEGACY_INDEX');
    from = data.schemaVersion;
    include(index,'derived',bytes);
  }
  const retired = retiredFiles(root);
  for (const name of retired) include(base+'/.index/'+name,'derived');
  const instructions = !old ? 'create' : old.equals(next ?? Buffer.alloc(0)) ? 'unchanged' : 'update';
  const descriptor = {treeId,setting,from,files,missingSources,retiredFiles:retired,instructions,
    original:old && digest(old),next:next && digest(next),records:records.length};
  return {tree,descriptor,old,next,pages,records,blocked,diff:proposed};
}
export function previewMigration(root) {
  const project = resolveProject(root), {trees,unavailable}=treeList(project);
  const result = {operation:'preview',to:'sqlite-1',unavailable};
  if (project.dir) {
    const file = join(project.dir,'migration.json');
    if (stat(file,false,true)) {
      const state=load(file); result.phase=state.phase;
      if (state.phase!=='complete' && state.phase!=='requested') return {...result,resume:true};
      if (state.phase==='complete') {
        for (let i=trees.length-1;i>=0;i--) if (state.done.includes(trees[i].treeId)) trees.splice(i,1);
      }
    }
  }
  const rows=trees.map(tree=>inspectTree(tree,true));
  const first=rows[0];
  const occupied=!result.phase && trees.some(tree=>fs.existsSync(join(tree.root,base,'.sync.lock')));
  return {...result,occupied,blocked:rows.some(r=>r.blocked),trees:rows.map(r=>r.descriptor),
    mode:first?.descriptor.setting.mode,from:first?.descriptor.from,resetSelection:!!first?.descriptor.setting.reason,
    instructions:first?.descriptor.instructions ?? 'unchanged',diff:first?.diff ?? 'Unchanged',
    retiredFiles:first?.descriptor.retiredFiles??[],dropVectors:!!first?.descriptor.retiredFiles.length,
    index:rows.length?'transfer':'unchanged'};
}
export function lockTree(ctx,tree) {
  const file = join(ctx.dir,'legacy-lock-'+tree.treeId+'.json');
  const target = localPath(tree.root,base+'/.sync.lock',{kind:'file',allowMissing:true});
  if (stat(file,false,true) && stat(target,false,true)) {
    const old = load(file), current=stat(target);
    if (current.dev===old.dev && current.ino===old.ino && read(target).toString()===old.pid+'\n') {
      try { process.kill(old.pid,0); }
      catch (e) { if(e.code==='ESRCH') fs.unlinkSync(target); }
    }
  }
  const lock=acquireMemoryLock(tree.root);
  try {
    const {dev,ino}=stat(target);
    save(file,{dev,ino,pid:process.pid});
    return ()=>{lock.release();fs.unlinkSync(file);};
  } catch (e) { lock.release(); throw e; }
}
export function copyLegacy(dir,rows) {
  for (const row of rows) {
    const {tree,descriptor,old}=row;
    const target=mkdir(join(dir,tree.treeId));
    if (old) write(join(target,'AGENTS.md'),old);
    write(join(target,'selection.json'),JSON.stringify(descriptor.setting));
    for (const item of descriptor.files) {
      const dest=join(target,item.path);
      mkdir(dirname(dest));
      const bytes=readLocalFile(tree.root,item.path);
      check(digest(bytes)===item.sha256,'SOURCE_CHANGED');
      write(dest,bytes);
    }
  }
}
