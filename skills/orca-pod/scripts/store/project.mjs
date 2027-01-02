import fs from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID,createHash,randomBytes} from 'node:crypto';
import {plainFolderRoot} from '../config-location.mjs';

export const digest = value => createHash('sha256').update(value).digest('hex');
export const home = () => join(fs.realpathSync(homedir()),'.orca-pod');
export function checkPath(file, directory=false) {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return false;
  if (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile() && stat.nlink===1)
      || (process.getuid && stat.uid !== process.getuid())) throw Error('Unsafe memory path or owner');
  return true;
}
export function secureDir(path) {
  const dir=resolve(path);
  if (!dir.startsWith(home()+'/') && !dir.startsWith(home()+'\\') && dir!==home()) throw Error('Outside memory home');
  if (dir!==home()) secureDir(dirname(dir));
  if (!checkPath(dir,true)) {
    try { fs.mkdirSync(dir,{mode:0o700}); } catch(e) { if(e.code!=='EEXIST') throw e; }
    checkPath(dir,true);
  }
  if (process.getuid && (fs.statSync(dir).mode & 0o022)) throw Error('Writable by another account');
  return dir;
}
function flush(dir){
  if(process.platform==='win32') return;
  const fd=fs.openSync(dir,'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function atomic(file,data,exclusive=false) {
  const parent=secureDir(dirname(file)), tmp=join(parent,'.part-'+randomUUID());
  try {
    fs.writeFileSync(tmp,Buffer.isBuffer(data)||typeof data==='string'?data:JSON.stringify(data),{mode:0o600,flag:'wx',flush:true});
    checkPath(file);
    if(exclusive) fs.linkSync(tmp,file);
    else fs.renameSync(tmp,file);
  } finally { fs.rmSync(tmp,{force:true}); }
  flush(parent);
}
const identity = path => {
  const s=fs.statSync(path,{bigint:true});
  if (!s.ino) throw Error('Ambiguous filesystem identity');
  return digest([s.dev,s.ino,s.birthtimeNs].join('-'));
};
function git(cwd,...args) {
  const r=spawnSync('git',['-C',cwd,...args],{encoding:'utf8',timeout:5000,maxBuffer:16777216,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'}});
  if(r.error || r.status) {
    if(r.status===1 && (args.includes('-q') || args.includes('--quiet'))) return null;
    if(r.error?.code==='ENOENT' || /not a git repository/.test(r.stderr)) return null;
    throw Error('Git unavailable or unsafe; memory unchanged');
  }
  return r.stdout.trim();
}
function locate(cwd) {
  const work=fs.realpathSync(cwd);
  const out=git(work,'rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir');
  if(out) {
    const [root,common,...extra]=out.split('\n');
    if(!root || !common || extra.length) throw Error('Ambiguous Git identity');
    return {root:fs.realpathSync(root),commonDir:fs.realpathSync(common)};
  }
  for(let d=work;dirname(d)!==d;d=dirname(d))
    if(fs.lstatSync(join(d,'.git'),{throwIfNoEntry:false})) throw Error('Git unavailable; cannot identify project');
  return {root:plainFolderRoot(work),commonDir:null};
}
export function snapshot({root,commonDir}) {
  if(!commonDir) return {branch:null,revision:null};
  const branch=git(root,'symbolic-ref','-q','--short','HEAD') || null;
  const line=git(root,'rev-parse','--verify','--quiet','HEAD');
  return {branch,revision:line || null};
}
export function resolveProject(cwd,{create=false,migrate=false,expectedBinding}={}) {
  const {root,commonDir}=locate(cwd);
  const key=identity(commonDir || root), treeId=identity(root);
  const registry=join(home(),'registry'), file=join(registry,key+'.json');
  const legacy=fs.existsSync(join(root,'.orca-pod','memory'));
  const binding=digest(key+'/'+treeId);
  if(expectedBinding!==undefined && binding!==expectedBinding) throw Error('Project changed. Reopen setup.');
  const base={root,commonDir,treeId,legacy,binding};
  checkPath(home(),true);
  checkPath(registry,true);
  if(!checkPath(file)) {
    if(!create || (legacy && !migrate)) return {...base,status:legacy?'legacy':'new'};
    if(!commonDir) {
      const marker=join(root,'.orca-pod');
      if(!checkPath(marker,true)) fs.mkdirSync(marker,{recursive:true,mode:0o700});
    }
    const registration={key,projectId:randomUUID(),token:randomBytes(32).toString('hex'),initializing:true};
    try { atomic(file,registration,true); } catch(e) { if(e.code!=='EEXIST') throw e; }
  }
  const reg=JSON.parse(fs.readFileSync(file,'utf8'));
  if(reg.key!==key || !/^[0-9a-f-]{36}$/.test(reg.projectId) || !/^[0-9a-f]{64}$/.test(reg.token)) throw Error('Ambiguous project registration');
  const dir=join(home(),'projects',reg.projectId), dbPath=join(dir,'memory.sqlite');
  checkPath(dirname(dir),true); checkPath(dir,true);
  const present=checkPath(dbPath);
  const status=reg.initializing?'initializing':present?'ready':'missing';
  const pipe=digest(reg.token).slice(0,32);
  const socket=process.platform==='win32'?String.raw`\\.\pipe\orca-${pipe}`:join('/tmp','orca-'+pipe+'.sock');
  return {...base,dir,dbPath,status,projectId:reg.projectId,token:reg.token,socket,
    finish(){ if(reg.initializing) atomic(file,{...reg,initializing:false}); }};
}
let tested;
export function probe() {
  if(tested) return tested;
  if(Number(process.versions.node.split('.')[0])<24) throw Error('Project memory requires Node.js 24+ with built-in SQLite and FTS5. Found '+process.version);
  const sqlite=process.getBuiltinModule('node:sqlite');
  if(!sqlite?.DatabaseSync) throw Error('Built-in SQLite unavailable on '+process.version);
  const dir=fs.mkdtempSync(join(tmpdir(),'pod-sqlite-'));
  let db,copy;
  try {
    db=new sqlite.DatabaseSync(':memory:');
    const version=db.prepare('SELECT sqlite_version() AS version').get().version;
    const [major,minor,patch]=version.split('.').map(Number);
    if(major<3 || (major===3 && minor<52 && !(minor===51 && patch>=3 || minor===50 && patch>=7 || minor===44 && patch>=6)))
      throw Error('SQLite '+version+' lacks a verified WAL reset fix');
    db.exec("BEGIN; CREATE VIRTUAL TABLE docs USING fts5(body); INSERT INTO docs VALUES ('probe'); COMMIT");
    const path=join(dir,'copy');
    db.prepare('VACUUM INTO ?').run(path);
    copy=new sqlite.DatabaseSync(path,{readOnly:true});
    if(!copy.prepare("SELECT rowid FROM docs WHERE docs MATCH 'probe'").get()) throw Error('FTS5 restore failed');
    return tested={node:process.version,sqlite:version,fts5:true,restore:true};
  } finally { copy?.close(); db?.close(); fs.rmSync(dir,{recursive:true,force:true}); }
}

// Hash only the current worktree delta. Worktree-specific review observations
// are retained by the service, never in the code under review.
export function reviewHash(ctx,files=[]) {
  const paths=new Set(files);
  if(ctx.commonDir) {
    const run=spawnSync('git',['-C',ctx.root,'ls-files','-z','--modified','--others','--exclude-standard'],
      {timeout:5000,encoding:'utf8',maxBuffer:4*1024*1024});
    if(run.status!==0) throw Error('Cannot freeze worktree');
    for(const name of run.stdout.split('\0')) if(name && !name.startsWith('.orca-pod/') && !name.startsWith('graphify-out/')) paths.add(name);
  }
  const entries=[ctx.revision,ctx.commonDir?git(ctx.root,'ls-files','--stage','-z'):null];
  for(const name of [...paths].sort()){
    if(typeof name!=='string'||name.includes('\\')||name.split('/').some(s=>!s||s==='..'||s==='.')) throw Error('Unsafe review file');
    const path=join(ctx.root,name),stat=fs.lstatSync(path,{throwIfNoEntry:false});
    if(!stat){entries.push([name,null]);continue;}
    if(!stat.isFile()||fs.realpathSync(path)!==path) throw Error('Unsafe review input');
    entries.push([name,digest(fs.readFileSync(path))]);
  }
  return digest(JSON.stringify(entries));
}
