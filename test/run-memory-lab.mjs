// Test a committed product revision without merging this branch into it.
import {execFileSync,spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [level='Quick',ref='main',...extra]=process.argv.slice(2);
if(extra.length || !['Quick','Standard','Full'].includes(level)) {
  throw Error('Usage: node test/run-memory-lab.mjs [Quick|Standard|Full] [local Git revision]');
}
const scripts=dirname(fileURLToPath(import.meta.url));
const root=dirname(scripts);
const kit=resolve(process.env.ORCA_EVAL_KIT || join(root,'../OrcaPod-Memory-Goal'));
const results=resolve(process.env.ORCA_EVAL_RESULTS || join(root,'../OrcaPod-Memory-Results'));
const assets=join(results,'lab');
const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',
  GRAPHIFY_MAX_WORKERS:'1',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1',VECLIB_MAXIMUM_THREADS:'1',
  RAYON_NUM_THREADS:'1',TOKENIZERS_PARALLELISM:'false',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'};
for(const name of Object.keys(env)) if(name.startsWith('GIT_') && !['GIT_OPTIONAL_LOCKS','GIT_NO_LAZY_FETCH','GIT_TERMINAL_PROMPT'].includes(name)) delete env[name];
const git=(...args)=>execFileSync('git',['-C',root,...args],{env,maxBuffer:64*1024*1024});
const commit=git('rev-parse','--verify','--end-of-options',ref+'^{commit}').toString().trim();
const required=[join(kit,'verify-kit.mjs'),join(kit,'SHA256SUMS')];
if(level!=='Quick') {
  env.ORCA_TEST_E5_HOME ||= join(assets,'home/.orca-pod/models-v1');
  env.ORCA_RECOVERY_E5 ||= env.ORCA_TEST_E5_HOME;
  env.ORCA_TEST_GRAPHIFY ||= join(assets,'graphify/bin/graphify');
  required.push(env.ORCA_TEST_E5_HOME,env.ORCA_RECOVERY_E5,env.ORCA_TEST_GRAPHIFY);
}
if(level==='Full') required.push(join(results,'COVERAGE.json'));
for(const path of required) if(!fs.existsSync(path)) throw Error('Missing local input: '+path);
const dir=fs.mkdtempSync(join(tmpdir(),'pod-lab-'));
try {
  const checkout=join(dir,'product'),home=join(dir,'home');
  fs.mkdirSync(checkout);fs.mkdirSync(home);
  execFileSync('tar',['-xf','-','-C',checkout],{input:git('archive','--format=tar',commit),env});
  for(const name of ['memory-tiers.mjs','memory-lifecycle.mjs']) {
    const target=join(checkout,'test',name);
    if(fs.existsSync(target)) throw Error('Choose a product revision without the lab: '+basename(target));
    fs.copyFileSync(join(scripts,name),target,fs.constants.COPYFILE_EXCL);
  }
  Object.assign(env,{HOME:home,USERPROFILE:home,TMPDIR:dir,TEMP:dir,TMP:dir,XDG_CACHE_HOME:join(home,'.cache'),GIT_CONFIG_NOSYSTEM:'1'});
  const args=[process.execPath,'test/memory-tiers.mjs',level,kit,results];
  const cmd=process.platform==='darwin'?['/usr/sbin/taskpolicy','-b','/usr/bin/nice','-n','16',...args]:args;
  console.log(JSON.stringify({level,ref,commit,kit,...(level==='Full'?{existingEvidence:results}:{})}));
  const run=spawnSync(cmd[0],cmd.slice(1),{cwd:checkout,env,stdio:'inherit'});
  if(run.error) throw run.error;
  process.exitCode=run.status??1;
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
