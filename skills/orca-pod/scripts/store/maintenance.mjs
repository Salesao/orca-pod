import {utility} from './utility.mjs';
import {randomUUID} from 'node:crypto';
import {digest} from './project.mjs';
import {profiles} from './search-profiles.mjs';
import {verifySearch,rebuildSearch} from './search-index.mjs';
import {syncWiki} from './wiki.mjs';
import {applicable,changedSources} from './knowledge.mjs';
import {backup,recovery} from './recovery.mjs';
import {legacyLookup} from './legacy-sources.mjs';
import {meta} from './recovery-snapshots.mjs';

export async function maintain(db,ctx,q,write){
  const start=performance.now();
  const effective=profiles({...ctx.profiles,maintenance:q.profile||ctx.profiles.maintenance,
    customMaintenance:q.customMaintenance||ctx.profiles.customMaintenance});
  const profile=effective.maintenance, limit=effective.customMaintenance;
  const missingSourcesOnly=q.missingSourcesOnly??false;
  if(typeof missingSourcesOnly!=='boolean'||missingSourcesOnly &&
    (profile==='Light'||q.erase||q.expiryEvent||q.candidates)) throw Error('Invalid missing source review');
  const previous=q.resume && db.prepare('SELECT * FROM maintenance WHERE id=?').get(q.resume);
  if(q.resume && (!previous||previous.profile!==profile||previous.cursor===null)) throw Error('Invalid continuation');
  const saved=previous?JSON.parse(previous.summary):{};
  const selection=digest(JSON.stringify([ctx.treeId,ctx.revision,ctx.branch,ctx.role,ctx.agent,ctx.generation,
    profile,limit,q.knowledgeIds,q.erase,q.expiryEvent,q.candidates,...(missingSourcesOnly?['missingSourcesOnly']:[])]));
  if(previous && saved.selection!==selection) throw Error('Invalid continuation: different scope, payload or limits');
  const inputHash=digest(JSON.stringify([ctx.treeId,ctx.role,ctx.agent,q]));
  const runId=q.resume||inputHash;
  if(q.knowledgeIds && (!Array.isArray(q.knowledgeIds)||q.knowledgeIds.some(id=>typeof id!=='string'))) throw Error('Invalid knowledgeIds');
  if(q.erase && (!Array.isArray(q.erase)||q.erase.some(x=>!x?.knowledgeId||!x.expectedVersion))) throw Error('Invalid erasure selection');
  if(q.candidates && (!Array.isArray(q.candidates)||profile!=='Deep')) throw Error('Deep profile required for candidates');
  const count=()=>db.prepare(`SELECT (SELECT count(*) FROM knowledge) knowledge,
    (SELECT count(*) FROM disputes WHERE closed IS NULL) disputes,
    (SELECT count(*) FROM wiki WHERE pending IS NOT NULL) pending,
    (SELECT count(*) FROM applicability WHERE until IS NULL AND flags LIKE '%NEEDS_REVIEW%') uncertain`).get();
  const before=count(), reasons=[], findings=[], removed=[];
  let cursor=previous?.cursor||'',operations=0,tokens=0,scanned=0;
  const allowed=()=>performance.now()-start<limit.timeMs && operations<limit.operations;
  if(!q.apply) return {preview:true,runId,profile,limit,before,missingSourcesOnly};
  const startEvent=meta(db).event;
  const backupId=profile==='Deep'?(saved.backupId||backup(db,ctx,'Full').backupId):undefined;
  if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').get()) throw Error('RECOVERY_REQUIRED');
  try {verifySearch(db);} catch {rebuildSearch(db);operations++;}
  if(allowed() && changedSources(db,ctx).length) {write({command:'refresh',operationId:randomUUID()});operations++;}
  const filter=q.knowledgeIds?JSON.stringify(q.knowledgeIds):null;
  const scope=applicable(ctx,{history:true});
  const missing=`SELECT DISTINCT e.source FROM support s JOIN evidence e ON e.id=s.evidence_id
    WHERE e.type='legacy-file' AND e.available=0 AND s.version_id=`;
  const files=db.prepare(missing+'? ORDER BY e.source');
  const lookup=legacyLookup(ctx,()=>{
    if(!allowed()) return 0;
    operations++;
    return limit.timeMs-(performance.now()-start);
  });
  // An assessment replaces the applicability row. Its first ID stays stable
  // throughout all changes of flags/score for that version and scope.
  const rows=saved.scanDone?[]:db.prepare(`WITH work AS (
    SELECT k.id,k.id||':'||v.id||':'||(SELECT initial.id FROM applicability initial
      WHERE initial.version_id=v.id AND initial.scope=a.scope ORDER BY initial.since,initial.rowid LIMIT 1) AS position,
    k.retention,k.pinned,k.expires,v.id AS version,a.flags,a.state,
    (SELECT count(*) FROM links WHERE src=v.id OR dst=v.id) AS links
    FROM knowledge k JOIN versions v ON v.knowledge_id=k.id JOIN applicability a ON a.version_id=v.id
    WHERE a.until IS NULL AND ${scope.sql} AND (? IS NULL OR k.id IN (SELECT value FROM json_each(?)))
    ${missingSourcesOnly?'AND EXISTS ('+missing+'v.id)':''})
    SELECT * FROM work WHERE position>? ORDER BY position LIMIT ?`).all(...scope.params,filter,filter,cursor,limit.objects+1);
  const touched=new Set();
  for(const row of rows) {
    if(!allowed()||scanned>=limit.objects){reasons.push('Object, operation or time budget');break;}
    if(removed.includes(row.id)){cursor=row.position;scanned++;continue;}
    if(profile!=='Light') row.utility=utility(db,ctx,row.version);
    const issue=profile!=='Light' && (row.utility?.incorrect || row.utility?.samples>=3 && !row.utility.used ||
      row.flags!=='[]'||row.state==='CANDIDATE'||profile==='Deep'&&row.links);
    if(issue) {
      if(row.flags.includes('SOURCE_MISSING')) {
        const refs=files.all(row.version);
        if(refs.length) row.missingSources=refs.map(ref=>lookup(ref.source));
      }
      let finding=row;
      if(Buffer.byteLength(JSON.stringify(row))>limit.tokens) {
        finding={id:row.id,version:row.version};
        if(row.missingSources) reasons.push('Source details exceed token budget');
      }
      const cost=Buffer.byteLength(JSON.stringify(finding));
      if(tokens+cost>limit.tokens) {reasons.push('Token budget');break;}
      tokens+=cost;findings.push(finding);
      if(row.missingSources?.some(s=>s.status==='inspection-incomplete')) reasons.push('Incomplete source inspection');
    }
    cursor=row.position;scanned++;touched.add(row.id);
    const selected=q.erase?.find(x=>x.knowledgeId===row.id && x.expectedVersion===row.version);
    if((selected && profile!=='Light')||row.retention==='TEMPORARY'&&row.expires===q.expiryEvent) {
      const latest=db.prepare('SELECT id FROM versions WHERE knowledge_id=? ORDER BY event DESC,rowid DESC LIMIT 1').get(row.id);
      if(latest.id!==row.version) {reasons.push('Stale version skipped');continue;}
      try {
        const result=await recovery(db,{...ctx,maintenance:true,userApproved:false,expiryEvent:q.expiryEvent},
          {command:'erase',apply:true,operationId:digest(runId+row.version),knowledgeId:row.id,expectedVersion:row.version});
        if(!result.cleaned) return {runId,incomplete:true,removed,blocked:row.id};
        removed.push(row.id);operations++;
      } catch(e) {if(e.message!=='DENIED') throw e;reasons.push('Protected or required by dependency');}
    }
  }
  const wiki=allowed()?syncWiki(db,ctx,touched):{pending:true};
  const scanDone=scanned===rows.length;
  let candidateIndex=saved.candidateIndex||0;
  const candidates=q.candidates||[];
  if(scanDone && profile==='Deep') for(;candidateIndex<candidates.length;candidateIndex++) {
    const item=candidates[candidateIndex],cost=Buffer.byteLength(JSON.stringify(item));
    if(cost>limit.tokens) {reasons.push('Candidate exceeds token budget');continue;}
    if(!allowed()||tokens+cost>limit.tokens) {reasons.push('Candidate deferred');break;}
    write({...item,command:'publish',state:'CANDIDATE',operationId:item.operationId||runId+'-'+candidateIndex});
    tokens+=cost;
    operations++;
  }
  const more=!scanDone||candidateIndex<candidates.length;
  const changed=meta(db).event!==startEvent || !!(wiki.exported||wiki.pending||wiki.conflicts);
  const summary={before,after:count(),changed,wiki,scanned,tokens,operations,removed:removed.length,reasons,elapsedMs:performance.now()-start,
    selection,scanDone,candidateIndex,backupId};
  const result=write({command:'maintenance',inputHash,profile,runId,cursor:more?cursor:null,summary,operationId:q.operationId||randomUUID()});
  return {...result,runId,profile,limit,findings,resume:more?runId:null};
}
