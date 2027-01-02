import {writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {profileDefaults} from '../../skills/orca-pod/scripts/store/search-profiles.mjs';
const store=fileURLToPath(new URL('../../skills/orca-pod/scripts/store/',import.meta.url));
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const folder=resolve(process.argv[2]);
const ranking=readFileSync(join(store,'search.mjs'),'utf8').match(/^const config = (.*);/m)[1];
const files=Object.fromEntries(readdirSync(store).filter(f=>!f.includes('test')).map(f=>[f,sha(join(store,f))]));
const settings={timestamp:new Date().toISOString(),node:process.version,ranking,profileDefaults,files,
  packageHashes:Object.fromEntries(['R.lock','Q.lock','collect.lock','stories-manifest.json'].map(f=>[f,sha(join(folder,f))])),
  comparator:'3b93a01feb79c6955bcd15ba1d22ca5beb60c64f',device:'cpu',
  participants:['v15-basic','new-basic','v15-local','new-local','new-always','R','Q0','Q1'],
  profiles:{context:'Custom',customContext:{tokens:16384,agent:4000000,task:16000000},resources:'Balanced'},
  principal:['hit5','all5','ndcg5','envelope1024'],secondary:['hit1','hit8','mrr10','recall5','envelope512','envelope2048','nonempty'],
  independentUnit:'project for synthetic, topic for archive, repetition pair for mixed (one trace, no population claim)',
  inference:{interval:0.95,resamples:10000,qualityLowerMargin:-0.02,cpuUpperRatio:0.8,answerMetric:'not measured without a common agent',criticalIntegrityGate:true},
  envelope:'Same ranked source ID and full document, UTF-8 bytes upper estimate. Stop before a document exceeds the limit. No partial credit.',
  mixed:'100 reads (first 80 test, repeat first 20), add every 10 reads, edit every 20, delete every 50. 5 paired rounds, alternate order.'};
writeFileSync(join(folder,'frozen.json'),JSON.stringify(settings,null,2)+'\n',{flag:'wx'});
