// Optional offline reproduction of the setup form's comparison. Requires the
// original OrcaPod-Search data files and an already installed local E5 runtime.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildIndex,collectCorpus} from '../skills/orca-pod/scripts/memory-index.mjs';
import {localModelPresent,modelHome,saveSelection} from '../skills/orca-pod/scripts/memory-model.mjs';
import {publishIndex} from '../skills/orca-pod/scripts/memory-vectors.mjs';

const directory = process.argv[2];
if (!directory) throw new Error('Usage: node test/memory-quality.mjs <OrcaPod-Search directory>');
function dataset(file,digest) {
  const raw = fs.readFileSync(join(directory,file));
  assert.equal(createHash('sha256').update(raw).digest('hex'),digest,'Unexpected '+file);
  return JSON.parse(raw);
}
const docs = dataset('corpus.json','5cac72335f07cf07164650453c59f3ff63ee17bc7119a726f9d65dbdb34f6903');
const questions = dataset('test.json','5b7692a852382cddd937d9170e416da00f716aecf1f96b4fa50c1ba0f730eb5c');
const query = fileURLToPath(new URL('../skills/orca-pod/scripts/memory-query.mjs',import.meta.url));
if (!localModelPresent()) throw new Error('This benchmark requires an installed E5 model and runtime.');
const home = modelHome();
const temp = fs.mkdtempSync(join(tmpdir(),'pod-quality-'));
try {
  const root = join(temp,'project');
  process.env.ORCA_MODEL_HOME = join(temp,'private');
  for (const dir of ['runtime','models/G_E5']) {
    fs.cpSync(join(home,dir),join(modelHome(),dir),{recursive:true,mode:fs.constants.COPYFILE_FICLONE});
  }
  fs.mkdirSync(join(root,'.orca-pod/memory/.index'),{recursive:true});
  fs.mkdirSync(join(root,'docs/superpowers/specs'),{recursive:true});
  for (const doc of docs) {
    assert.match(doc.id,/^file:docs\/superpowers\/specs\/[a-zA-Z0-9_-]+\.md$/);
    const file = join(root,doc.id.slice(5));
    fs.writeFileSync(file,doc.text,{flag:'wx'});
    const time = doc.time ?? Date.UTC(2025,0,doc.day)/1000;
    fs.utimesSync(file,time,time);
  }
  const index = buildIndex(collectCorpus(root));
  assert.deepEqual(new Set(index.sources.map(s=>s.id)),new Set(docs.map(d=>d.id)));
  for (const mode of ['basic','local']) {
    saveSelection(root,mode === 'basic' ? {mode} : {mode,id:'e5-small',preference:'cpu',device:'cpu'});
    const {diagnostics} = await publishIndex(root,index,null);
    assert.equal(diagnostics.mode,mode,diagnostics.reason);
    const metrics = {mode,documents:docs.length,answerable:0,top1:0,top5:0,unanswerable:0,nonempty:0};
    for (const {q,gold} of questions) {
      const row = JSON.parse(execFileSync(process.execPath,[query,'search',q,'--limit','10'],{cwd:root}));
      assert.equal(row.status,'CURRENT');
      assert.ok(row.diagnostics.mode===mode || row.diagnostics.skipped || row.diagnostics.mode==='direct');
      const ids = row.result.map(hit=>hit.id);
      if (gold.length) {
        metrics.answerable++;
        metrics.top1 += Number(gold.includes(ids[0]));
        metrics.top5 += Number(ids.slice(0,5).some(id=>gold.includes(id)));
      } else {
        metrics.unanswerable++;
        metrics.nonempty += Number(ids.length>0);
      }
    }
    console.log(JSON.stringify(metrics));
  }
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
