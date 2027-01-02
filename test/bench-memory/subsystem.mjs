// Sealed retrieval experiment only. Each JSON line is a fresh corpus. Content
// is untrusted data; no session, answer, timestamp hint or instruction is run.
import {DatabaseSync} from 'node:sqlite';
import {createInterface} from 'node:readline';
import {mkdtempSync,readFileSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const [name,lab,source]=process.argv.slice(2);
assert(['new-basic','v15-basic','Q0','R'].includes(name));
const root = mkdtempSync(join(tmpdir(),'subsystem-'));
const customContext = {tokens:16384,agent:4000000,task:16000000};
async function fresh(db,docs) {
  const {initializeSearch,indexVersion} = await import('../../skills/orca-pod/scripts/store/search-index.mjs');
  const {search,closeSearch} = await import('../../skills/orca-pod/scripts/store/search.mjs');
  const ctx={projectId:randomUUID(),treeId:'tree',root,branch:'main',generation:1,session:'bench',task:'t1',agent:'a',
    role:'standalone',mode:'basic',profiles:{context:'Custom',customContext}};
  db.exec(readFileSync(new URL('../../skills/orca-pod/scripts/store/schema.sql',import.meta.url),'utf8'));
  initializeSearch(db);
  db.exec('BEGIN');
  db.prepare('INSERT INTO meta VALUES (?,?,?,?)').run(ctx.projectId,1,docs.length,1);
  const k=db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?)');
  const v=db.prepare('INSERT INTO versions VALUES (?,?,?,?,?,?,?,?,?,?)');
  const a=db.prepare('INSERT INTO applicability VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  for(const [i,text] of docs.entries()){
    const id=String(i).padStart(6,'0');
    const subject=text.match(/^# (.+)$/m)?.[1]?.slice(0,200) || 'Document';
    k.run(id,subject,'observation','PERSISTENT',0,null);
    v.run(id,id,null,subject,'observation',text,'','{}',i+1,'2025-01-01T00:00:00Z');
    a.run(id,id,'{}',null,null,i+1,null,'ACTIVE','[]',80,'test',null);
    indexVersion(db,{id,subject,text,attributes:{}});
  }
  db.exec('COMMIT');
  assert.equal(db.prepare('SELECT count(*) AS n FROM search_content').get().n,docs.length);
  return {
    async search(value) {
      const row = await search(db,ctx,{command:'search',value,detail:'ids',limit:10});
      assert(!row.diagnostics?.encoded);
      return row.result.map(hit=>Number(hit.id));
    },
    close:()=>closeSearch()
  };
}
async function external(docs) {
  const work=mkdtempSync(join(root,'workspace-'));
  const dir=join(work,'docs/superpowers/specs');
  mkdirSync(dir,{recursive:true});
  mkdirSync(join(work,'.orca-pod/memory/records'),{recursive:true});
  for(const [i,text] of docs.entries()) writeFileSync(join(dir,'s'+String(i).padStart(6,'0')+'.md'),text);
  const ids = hits=>hits.map(h=>Number(h.id.match(/s(\d+)\.md$/)[1]));
  let engine;
  if(name==='v15-basic'){
    const {collectCorpus,buildIndex}=await import(resolve(source,'skills/orca-pod/scripts/memory-index.mjs'));
    const {searchRanked}=await import(resolve(source,'skills/orca-pod/scripts/memory-rank.mjs'));
    const index=buildIndex(collectCorpus(work));
    assert.equal(index.sources.length,docs.length);
    engine={search:q=>searchRanked(index,q,10,{}),close:()=>{}};
  }else{
    globalThis.remeBatch=true;
    const {adapter}=await import(resolve(lab,'adapter.mjs'));
    engine=await adapter(name)({root:work,repo:source});
    assert.equal(engine.indexedIds.length,docs.length);
  }
  return {
    search:async q=>ids(await engine.search(q,10)),
    close:async()=>{await engine.close();rmSync(work,{recursive:true});}
  };
}
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
try{
  for await (const line of input) {
    const {docs,questions}=JSON.parse(line);
    const db=new DatabaseSync(':memory:');
    const begin=performance.now();
    const engine=name==='new-basic'?await fresh(db,docs):await external(docs);
    const built=performance.now();
    const results=[];
    for(const q of questions){
      const start=performance.now();
      const ids=await engine.search(q);
      assert(ids.every(i=>Number.isSafeInteger(i)&&i>=0&&i<docs.length));
      results.push({ids,ms:performance.now()-start});
    }
    await engine.close();
    db.close();
    console.log(JSON.stringify({buildMs:built-begin,results}));
  }
} finally {
  if(globalThis.remeBatch)await (await import(resolve(lab,'adapter.mjs'))).shutdown();
  rmSync(root,{recursive:true});
}
