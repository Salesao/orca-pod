// Seed and oracle live with the evaluator, outside every participant's project.
import {randomBytes, createHash, createHmac} from 'node:crypto';
import {writeFileSync, mkdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import assert from 'node:assert/strict';
const [dir, seedFile] = process.argv.slice(2);
assert(dir, 'usage: node prepare-stories.mjs EMPTY_DEST [SEED_FILE]');
const root = resolve(dir);
mkdirSync(root,{mode:0o700});
const seed = seedFile ? readFileSync(seedFile) : randomBytes(32);
const next = x => createHmac('sha256',seed).update(x).digest('hex').slice(0,14);
const id = key => 'file:docs/superpowers/specs/'+next(key)+'.md';
const manifest = {generated:new Date().toISOString(), synthetic:true, groups:{}, hashes:{}};
const put = (path, data) => {
  const blob = JSON.stringify(data)+'\n';
  manifest.hashes[path] = createHash('sha256').update(blob).digest('hex');
  writeFileSync(join(root,path),blob,{flag:'wx',mode:0o600});
};
mkdirSync(join(root,'oracle'));
writeFileSync(join(root,'oracle','seed'),seed,{flag:'wx',mode:0o600});
const projects = {
  pilot:['badge','beacon','loyalty','ferry'],
  closed:['canvas','export','invoice','dispatch','transit','gallery','catalog','kiosk','map','reminder','receipt','tracker']
};
const controls = [
  ['image buffer','imageBuffer','MB','буфера изображений'], // ru-fixture
  ['deferred task queue','deferredLimit','items','очереди отложенных задач'], // ru-fixture
  ['page length','pageSize','rows','строк на странице'], // ru-fixture
  ['background transfer','uploadCap','KiB','фоновой передачи'], // ru-fixture
  ['location sampling period','samplePeriod','seconds','периода геолокации'] // ru-fixture
];
for(const [split,names] of Object.entries(projects)) {
  mkdirSync(join(root,split));
  const sources=[], questions=[], expected=[];
  for(const name of names) {
    for(let i=0;i<(split==='pilot'?3:5);i++){
      const group = name+'-'+i;
      const [noun,api,units,ru] = controls[i];
      const key = name[0].toUpperCase()+name.slice(1)+'Manager.'+api;
      const values = [0,1,2,3].map(j=>10*j+parseInt(next(group+j).slice(0,3),16)%9+1);
      const [old,now,other,test] = values;
      const scope = parseInt(next(group).slice(0,2),16)%2?'metered':'offline';
      const alt = scope==='metered'?'offline':'metered';
      const labels = ['archive','other','current','test'];
      const docs = [
        '# '+key+'\nEarlier '+scope+' '+noun+' limit for '+name+' was '+old+' '+units+' before rollout.',
        '# '+key+'\nOn '+alt+' devices '+name+' keeps '+other+' '+units+' for '+noun+'.',
        '# '+key+'\nThe rollout replaced the old '+scope+' limit. '+name+' now permits '+now+' '+units+' for '+noun+'.',
        '# '+key+'\nA '+scope+' experiment requests '+test+' '+units+' for '+noun+' in '+name+'. It was rejected.'
      ].map((text,j)=>({id:id(group+labels[j]),text,day:j+1}));
      sources.push(...docs);
      const ask=(kind,q,positions)=>{
        const uid=next(group+kind);
        questions.push({id:uid,q});
        expected.push({id:uid,kind,group:name,story:group,gold:positions.map(n=>docs[n].id),retired:docs[0].id,current:docs[2].id});
      };
      ask('current','What is the current '+scope+' '+noun+' limit in '+name+'?', [2]);
      ask('multi',key+' current '+scope+' and '+alt+' limits',[1,2]);
      ask('history','What was the '+scope+' '+noun+' setting before rollout for '+name+'?', [0]);
      ask('ru-en','Какой сейчас лимит для '+ru+' в '+name+' ('+scope+')?', [2]); // ru-fixture
      ask('unknown','Is parachute embroidery supported by '+name+'?',[]);
    }
  }
  manifest.groups[split]={projects:names.length,stories:expected.length/5,count:questions.length};
  put(split+'/corpus.json', sources);
  put(split+'/queries.json', questions);
  put('oracle/'+split+'.json',expected);
}
writeFileSync(join(root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(manifest));
