import { chunkSource, sourceFields, splitVersion } from './memory-chunks.mjs';
import { buildKnowledge, knowledgeVersion } from './memory-knowledge.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { localPath, readLocalFile } from './memory-files.mjs';

const indexPath = '.orca-pod/memory/.index/index.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function listFiles(root, rel, out) {
  let dir;
  try { dir = localPath(root, rel, {kind:'directory'}); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    const child = `${rel}/${entry.name}`;
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const reportDirectory = rel === '.orca-pod/reports' || rel.startsWith('.orca-pod/reports/');
    if (entry.isDirectory() && reportDirectory && ['baseline','snapshot','snapshots'].includes(entry.name)) continue;
    if (entry.isDirectory()) listFiles(root, child, out);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) out.push(child);
  }
}
function extractTitle(text, fallback) { return /^#\s+(.+)$/m.exec(text)?.[1].trim() || fallback; }
export function collectCorpus(root) {
  const files = [];
  listFiles(root, '.orca-pod/memory', files);
  listFiles(root, 'docs/superpowers', files);
  listFiles(root, '.orca-pod/reports', files);
  const recordsDir = '.orca-pod/memory/records';
  try {
    for (const ent of fs.readdirSync(localPath(root, recordsDir, {kind:'directory'}),{withFileTypes:true})) {
      if (ent.isFile() && !ent.isSymbolicLink() && ent.name.endsWith('.json')) files.push(`${recordsDir}/${ent.name}`);
    }
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return files.sort().map(relative => readSource(root,relative));
}

function readSource(root,relative) {
  const recordsDir = '.orca-pod/memory/records';
  const bytes = readLocalFile(root, relative), content = bytes.toString('utf8');
  if (!Buffer.from(content).equals(bytes)) throw new Error('Invalid UTF-8 memory source: '+relative);
  let record = null;
  if (relative.startsWith(`${recordsDir}/`)) {
    try { record = JSON.parse(content); } catch (error) { throw new Error(`Invalid record ${relative}: ${error.message}`); }
  }
  const kind = record ? 'record' : relative.startsWith('.orca-pod/memory/') ? 'memory' : relative.startsWith('.orca-pod/reports/') ? 'report' : relative.includes('/specs/') ? 'spec' : relative.includes('/plans/') ? 'plan' : 'document';
  const tags = record?.tags ?? (()=>{ const match = /^tags: (\[.*\])$/m.exec(content); try { return match ? JSON.parse(match[1]) : []; } catch { return []; } })();
  return {id:record ? `record:${record.taskId}` : `file:${relative}`,path:relative,kind,text:content,title:record?.title ?? extractTitle(content,path.basename(relative)),tags:Array.isArray(tags)?tags:[],summary:record?.summary ?? '',date:record?.recordedAt ?? fs.statSync(localPath(root,relative,{kind:'file'})).mtime.toISOString(),fingerprint:hash(bytes),verification:record?.verification ?? 'unknown',outcome:record?.outcome ?? 'unknown',pipeline:record?.pipeline ?? null,supersedes:record?.supersedes ?? []};
}

// Resolve full IDs only within the same namespace as collectCorpus. Never open an
// arbitrary path from an index, even when a stale entry claims it is a report.
export function readById(root,id) {
  let relative;
  if (/^record:[A-Za-z0-9_-]{1,120}$/.test(id)) {
    relative = '.orca-pod/memory/records/'+id.slice(7)+'.json';
  } else if (id.startsWith('file:')) {
    relative = id.slice(5);
    const base = ['docs/superpowers/', '.orca-pod/memory/', '.orca-pod/reports/'].find(p=>relative.startsWith(p));
    if (!base || !/\.md$/i.test(relative)) return null;
    const parts=relative.slice(base.length).split('/');
    if (parts.some(x=>!x || x.startsWith('.') || x.includes('\\'))) return null;
    if (base==='.orca-pod/reports/' && parts.some(x=>['snapshot','snapshots','baseline'].includes(x))) return null;
  } else return null;
  try {
    const source=readSource(root,relative);
    return source.id===id ? source : null;
  } catch(e) { if(e.code==='ENOENT') return null; throw e; }
}
// The compact JSON header holds the timestamp and optional vector manifest.
// Everything after contentDigest is an immutable payload. Verify its original
// bytes without building a second JSON string on every read.
function validDigest(data,bytes) {
  if (!/^[a-f0-9]{64}$/.test(data.contentDigest)) return false;
  const marker = Buffer.from('"contentDigest":"'+data.contentDigest+'",');
  const at = bytes.indexOf(marker);
  if (at<0) return false;
  const end = bytes.at(-1)===10 ? bytes.length-1 : bytes.length;
  return hash(bytes.subarray(at+marker.length,end))===data.contentDigest;
}

export function buildIndex(sources, previous = null, {whole=false}={}) {
  const prior = previous?.schemaVersion===2 && previous.storageVersion===2 && previous.splitVersion===splitVersion && previous.whole===whole ? previous : null;
  const old = new Map((prior?.sources ?? []).map(s=>[s.id,s]));
  const indexed = sources.map(source=>{
    const prev = old.get(source.id);
    if (prev && prev.path===source.path && prev.fingerprint===source.fingerprint && prev.date===source.date) return prev;
    const searchFields=sourceFields(source);
    const chunks=chunkSource(source,whole,searchFields);
    return {...source,searchFields,chunks};
  });
  if (prior?.knowledgeVersion===knowledgeVersion && prior.sources.length===indexed.length &&
      indexed.every((s,i)=>s===prior.sources[i])) return prior;
  if (new Set(indexed.map(s=>s.id)).size!==indexed.length) throw new Error('Duplicate memory source ID');
  const payload={schemaVersion:2,algorithmVersion:2,storageVersion:2,splitVersion,knowledgeVersion,whole,
    sources:indexed,...buildKnowledge(indexed)};
  const contentDigest=hash(JSON.stringify(payload).slice(1));
  return {generatedAt:new Date().toISOString(),contentDigest,...payload};
}

function validField(f) {
  return Array.isArray(f) && f.every(item=>Array.isArray(item) && typeof item[0]==='string' &&
    Number.isInteger(item[1]) && item[1]>0);
}
function validChunk(c,text,columns) {
  return c && Number.isInteger(c.from) && Number.isInteger(c.to) && c.from>=0 && c.to<=text.length &&
    c.to>=c.from && c.start>0 && c.end>=c.start && Array.isArray(c.section) &&
    (c.heading===undefined || (Number.isInteger(c.heading) && c.heading>=3 && c.heading<columns)) &&
    validField(c.terms);
}
function compatible(data,bytes) {
  if (!Array.isArray(data?.sources)) return false;
  const old = data.schemaVersion===1 && data.algorithmVersion===1;
  if (!old && (data.schemaVersion!==2 || data.algorithmVersion!==2 || data.storageVersion!==2 ||
      data.splitVersion!==splitVersion || data.knowledgeVersion!==knowledgeVersion || typeof data.whole!=='boolean' ||
      !data.graph || !Array.isArray(data.topics) || !Array.isArray(data.conflicts) || !validDigest(data,bytes))) return false;
  return data.sources.every(s=>s && typeof s.id==='string' && typeof s.path==='string' && typeof s.text==='string' &&
    hash(s.text)===s.fingerprint && (old ? typeof s.search?.body==='string' :
      Array.isArray(data.graph[s.id]) && Array.isArray(s.searchFields) && s.searchFields.length>=3 &&
      s.searchFields.every(validField) && Array.isArray(s.chunks) && s.chunks.length &&
      s.chunks.every(c=>validChunk(c,s.text,s.searchFields.length))));
}
export function readIndex(root) {
  let data,bytes;
  try { bytes=readLocalFile(root,indexPath); data=JSON.parse(bytes.toString('utf8')); }
  catch (e) { throw new Error(`Index unavailable or invalid: ${e.message}; ask the authorized writer to run memory-sync.mjs --index-only.`); }
  if (!compatible(data,bytes)) throw new Error('Incompatible search index; ask the authorized writer to run memory-sync.mjs --index-only.');
  return data;
}
export function checkFreshness(root,index,sources=collectCorpus(root)) {
  const previous = new Map(index.sources.map(s=>[s.id,s]));
  const current = new Map(sources.map(s=>[s.id,s]));
  const changed=[],missing=[],added=[];
  for (const [id,s] of previous) { if (!current.has(id)) missing.push(s.path); else if (current.get(id).fingerprint !== s.fingerprint) changed.push(s.path); }
  for (const [id,s] of current) if (!previous.has(id)) added.push(s.path);
  return {stale:!!(changed.length+missing.length+added.length),changed,missing,added};
}
// A v1 snapshot stays read-only. Rank its original text, never live additions
// or the obsolete all-terms fields. Writers always rebuild from current files.
export function forSearch(index) {
  if (index.schemaVersion !== 1) return index;
  const sources = index.sources.map(({search, ...source}) => source);
  return {...buildIndex(sources), generatedAt: index.generatedAt};
}
