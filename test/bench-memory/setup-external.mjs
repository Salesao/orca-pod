// Adapt only the embedding provider of the archived isolated test driver.
// Never modify the installed ReMe packages or the archived source.
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const [archive, env] = process.argv.slice(2);
assert(archive && env, 'usage: node setup-external.mjs ARCHIVE BENCH_VENVS');
const pinned = {
  'worker.py':'a6bd51a49e271be8d6d1a45c8a0127dd50d7abe5416c2e69dea4ffe0ef669efd',
  'qconfig.py':'99307f479dfc4902ffc9055e677dedcf8daa5831468d5a7e753e7d06a0cc04b5',
  'qwen.json':'9e474a32858e687ac657ec6f453a33780667acd9f574cb506afdf987679a9174',
  'adapter.mjs':'ca081f23415ae2fdbd8c01bfa709beda3217a5e3bdcb9e950053dbfe0b4c6029'
};
const hash = data => createHash('sha256').update(data).digest('hex');
for(const [file,sha] of Object.entries(pinned)){
  const source = readFileSync(join(archive,'historical/reme',file),'utf8');
  assert.equal(hash(source),sha);
  let patched = source.replaceAll('qwen3-0.6b','e5-small').replaceAll('1024','384');
  if(file==='adapter.mjs'){
    patched = patched.replaceAll("process.env.ORCA_DEVICE||'gpu'","'cpu'")
      .replace('const cache=process.env.REME_VECTOR_CACHE;','const cache=null;')
      .replace("trace({mode,op:'model',","trace({mode,op:'model',dimensions:profile.dimensions,query:profile.query,passage:profile.document,sha256:profile.sha256,")
      .replace('return {cached:false,vector:Array.from(result)};', 'assert(Math.abs(Math.hypot(...result)-1)<1e-4);return {cached:false,vector:Array.from(result)};');
  }
  writeFileSync(resolve(env,file),patched,{flag:'wx',mode:0o600});
  console.log(file,sha,hash(patched));
}
