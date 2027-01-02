// Diagnostic rerun. Use the same parent blobs, separate in-memory stores and
// the production search engine with a shared single-thread E5 worker.
import fs from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {change} from '../../../skills/orca-pod/scripts/store/knowledge.mjs';
import {initializeSearch,search,reindex,closeSearch} from '../../../skills/orca-pod/scripts/store/search.mjs';

const [study,lab,split]=process.argv.slice(2);
assert(['main','pilot'].includes(split));
const schema=fs.readFileSync(new URL('../../../skills/orca-pod/scripts/store/schema.sql',import.meta.url),'utf8');
const read=f=>JSON.parse(fs.readFileSync(f));
const sha=b=>createHash('sha256').update(b).digest('hex');
const folder=join(study,'anchor',split,'packets');
fs.mkdirSync(folder,{recursive:true});
process.env.ORCA_MODEL_HOME=join(lab,'home/.orca-pod/models-v1');
const roles=['planner','implementer','reviewer','chief'];
async function run(row) {
  const started=performance.now(),input=join(study,'inputs',split,row.id);
  const x=read(join(input,'input.json'));
  const root=join(input,'src');
  assert.equal(sha(Buffer.concat([fs.readFileSync(join(input,'input.json')),
    ...x.outlines.map(f=>fs.readFileSync(join(root,f.path)))])),row.checksum);
  const anchor=fs.readFileSync(join(root,x.path),'utf8').split('\n')[x.line-1].trim();
  const db=new DatabaseSync(':memory:');
  const ctx={root,session:'local-evaluation',task:row.id,role:'standalone',agent:'standalone',generation:1,
    projectId:'isolated-evaluation',treeId:row.id,mode:'local',setting:{mode:'local',device:'cpu',id:'e5-small'}};
  try {
    db.exec(schema);
    db.prepare('INSERT INTO meta VALUES(?,1,1,1)').run(ctx.projectId);
    initializeSearch(db);
    for(const {path,text} of x.outlines) change(db,ctx,{command:'publish',subject:path,kind:'observation',
      text,scope:{project:true},evidence:[{type:'file',path,method:'observed'}]},1);
    const d=await reindex(db,ctx,{all:true});
    assert.equal(d.mode,'local',d.reason);
    const t=performance.now();
    const packets={};
    for(const role of roles) {
      const host={...ctx,role,agent:role,...(role==='chief'||role==='reviewer'?{snapshot:1}:{})};
      // Planner sees a symbol and the original line. Never pass the file path
      // or expected replacement to the locator. Subsequent prompts already
      // include the known file and line, with full checks for mandatory facts.
      const q=role==='planner'?{work:'related',value:'Locate source for '+x.symbol,anchor}:{work:'precise',value:x.query};
      const response=await search(db,host,{command:'search',detail:'adaptive',...q,limit:3,tokens:4096});
      assert(!response.withhold && !response.diagnostics.partial);
      const {mode,skipped,encoded,route,anchor:match}=response.diagnostics;
      assert(mode==='local'||skipped);
      let shown='';
      const included=[];
      for(const v of response.result){
        assert(!v.required,'Protected evidence must not be condensed by the runner');
        let text=v.text;
        if(v.line) text=v.source+' L'+v.line+' '+anchor;
        else if(v.span) text=v.source+' '+text;
        const next=shown?shown+'\n'+text:text;
        if(Buffer.byteLength(next)>1024)break;
        shown=next;
        included.push({id:v.id,source:sha(v.source),matched:v.source===x.path,
          lineMatched:v.line===x.line && v.source===x.path,graph:false,excerpt:!!v.span,hash:sha(text)});
      }
      packets[role]={shown,included,mode,encoded,skip:!!skipped,route,match,
        candidates:response.result.length,bytes:Buffer.byteLength(shown)};
    }
    return {id:row.id,name:'anchor',checksum:row.checksum,roles:packets,reads:4,ms:performance.now()-started,searchMs:performance.now()-t};
  } finally {db.close();}
}

try {
  const cases=read(join(study,'manifest.json')).filter(r=>r.split===split);
  for(const [index,row] of cases.entries()) {
    const dest=join(folder,row.id+'-anchor.json');
    if(fs.existsSync(dest)) {assert.equal(read(dest).checksum,row.checksum);continue;}
    const packet=await run(row);
    fs.writeFileSync(dest+'.tmp',JSON.stringify(packet)+'\n');
    fs.renameSync(dest+'.tmp',dest);
    console.log(index+1,packet.roles.planner.match,Math.round(packet.ms));
    await delay(310);
  }
} finally {await closeSearch();}
