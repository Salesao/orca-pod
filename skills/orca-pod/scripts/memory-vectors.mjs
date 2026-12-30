import fs from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {localPath,replaceLocalFile} from './memory-files.mjs';
import {modelInput,splitVersion} from './memory-chunks.mjs';
import {readSelection,modelProfile,openModel,localModelPresent,resolveLocalDevice,saveSelection} from './memory-model.mjs';

const dir = '.orca-pod/memory/.index/';
const hash = data => createHash('sha256').update(data).digest('hex');
const space = profile => hash(JSON.stringify([profile.space,splitVersion]));
export const countChunks = index => index.sources.reduce((n,s)=>n+s.chunks.length,0);
export function* inputs(index) {
  for (const s of index.sources) for (const chunk of s.chunks) yield modelInput(s,chunk);
}
export function checkVector(v,size) {
  if (!(v instanceof Float32Array) || v.length!==size) throw new Error('Embedding dimension mismatch');
  let norm = 0;
  for (const x of v) norm+=x*x;
  if (!Number.isFinite(norm) || Math.abs(norm-1)>0.001) throw new Error('Invalid embedding norm');
  return v;
}
export function cosine(a,b) {
  let dot=0;
  for (let i=0;i<a.length;i++) dot+=a[i]*b[i];
  return dot;
}

export function selection(root) {
  try { return readSelection(root); }
  catch { return {mode:'basic',reason:'Invalid model settings'}; }
}
const selected = setting => modelProfile(setting.id,setting.device);

function openFile(root,manifest) {
  if (!/^[a-f0-9]{64}$/.test(manifest.digest) || !Number.isSafeInteger(manifest.dimensions) ||
      manifest.dimensions<1 || manifest.dimensions>65536 || !Array.isArray(manifest.hashes)) {
    throw new Error('Incompatible vector manifest');
  }
  const rel=dir+manifest.digest+'.f32';
  let fd;
  try {
    const file=localPath(root,rel,{kind:'file'});
    fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat=fs.fstatSync(fd);
    if (!stat.isFile() || stat.size!==manifest.hashes.length*manifest.dimensions*4) {
      throw new Error('Incomplete vector file');
    }
    return fd;
  } catch (error) {
    if (fd!==undefined) fs.closeSync(fd);
    if (error.code==='ENOENT') throw new Error('Missing vector file');
    throw error;
  }
}

// Fixed-size row buffer, independent of corpus size. Check the digest in the same pass.
function scan(fd,manifest,visit) {
  const row=new Float32Array(manifest.dimensions), digest=createHash('sha256');
  for (let i=0;i<manifest.hashes.length;i++) {
    if (fs.readSync(fd,row)!==row.byteLength) throw new Error('Incomplete vector row');
    digest.update(row);
    visit(checkVector(row,manifest.dimensions),i);
  }
  if (digest.digest('hex')!==manifest.digest) throw new Error('Vector checksum mismatch');
}

export function compatibleVectors(index,profile) {
  const m=index.vectors;
  if (!m || m.space!==space(profile) || profile.dimensions!==m.dimensions || !Array.isArray(m.hashes) ||
      index.vectorDigest!==hash(JSON.stringify(m)) || m.hashes.length!==countChunks(index)) return false;
  let i=0;
  for (const text of inputs(index)) if (hash(text)!==m.hashes[i++]) return false;
  return true;
}

export function vectorStatus(root,index,setting) {
  if (setting.mode!=='local') return {};
  const profile=selected(setting);
  const fields={profileSpace:profile.space,selectedSpace:space(profile),device:profile.device,
    preference:setting.preference ?? profile.device,pending:setting.pending};
  if (index.schemaVersion!==2 || !compatibleVectors(index,profile)) {
    return {...fields,compatible:false,reason:'Missing or incompatible vector index'};
  }
  try {
    const fd=openFile(root,index.vectors);
    try { scan(fd,index.vectors,()=>{}); } finally { fs.closeSync(fd); }
    return {...fields,compatible:true};
  } catch (error) { return {...fields,compatible:false,reason:error.message}; }
}

export async function queryCosines(root,index,setting,query,diagnostics={}) {
  const profile=selected(setting);
  if (!compatibleVectors(index,profile)) throw new Error('Missing or incompatible vector index');
  // Pin this generation before the first await. A concurrent sync can retire its
  // pathname while the reader still owns a consistent, read-only descriptor.
  const fd=openFile(root,index.vectors);
  let model;
  try {
    model=await openModel(profile);
    const vector=checkVector(await model.encode(query,'query'),profile.dimensions);
    diagnostics.encoded=1;
    diagnostics.device=profile.device;
    const scores=new Float64Array(index.vectors.hashes.length);
    scan(fd,index.vectors,(row,i)=>{ scores[i]=cosine(vector,row); });
    return scores;
  } finally {
    try { fs.closeSync(fd); } finally { await model?.close(); }
  }
}

async function generate(root,index,previous,profile,diagnostics) {
  const size=profile.dimensions;
  const old=previous?.vectors;
  const lookup=new Map();
  let fd, session, out;
  const rel=dir+'.orca-memory-'+randomUUID()+'.tmp';
  const temp=localPath(root,rel,{kind:'file',allowMissing:true});
  try {
    if (old && compatibleVectors(previous,profile)) {
      try {
        fd=openFile(root,old);
        scan(fd,old,(_,i)=>lookup.set(old.hashes[i],i));
        if (previous===index) return old;
      } catch { lookup.clear(); } // Only the writer may discard an invalid cache.
    }
    out=fs.openSync(temp,'wx+',0o600);
    const hashes=[], saved=new Map(), digest=createHash('sha256');
    const buffer=new Float32Array(size);
    for (const text of inputs(index)) {
      const key=hash(text);
      let row=buffer;
      if (lookup.has(key) || saved.has(key)) {
        const [file,offset]=lookup.has(key) ? [fd,lookup.get(key)] : [out,saved.get(key)];
        if (fs.readSync(file,buffer,0,buffer.byteLength,offset*buffer.byteLength)!==buffer.byteLength) throw new Error('Incomplete cached vector');
      } else {
        try {
          session ??= await openModel(profile);
          row=checkVector(await session.encode(text,'document'),size);
        } catch (error) {
          error.inferenceFailed = true;
          throw error;
        }
        diagnostics.encoded++;
      }
      digest.update(row);
      if (fs.writeSync(out,row)!==row.byteLength) throw new Error('Incomplete vector write');
      saved.set(key,hashes.length);
      hashes.push(key);
    }
    fs.fsyncSync(out);
    fs.closeSync(out);
    out=undefined;
    const sha=digest.digest('hex');
    const dest=localPath(root,dir+sha+'.f32',{kind:'file',allowMissing:true});
    fs.renameSync(temp,dest);
    return {space:space(profile),dimensions:size,digest:sha,hashes};
  } finally {
    if (out!==undefined) fs.closeSync(out);
    if (fd!==undefined) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
    await session?.close();
  }
}

// The atomic JSON rename is the sole commit point. Readers never modify a generation.
export async function publishIndex(root,index,previous,{dropVectors=false, setup}={}) {
  const original=setup?.setting ?? selection(root);
  let setting=original;
  const diagnostics={selection:setting.mode,mode:setting.mode,encoded:0,reason:setting.reason};
  let vectors;
  if (setting.mode==='local' && !dropVectors) {
    try {
      if (setting.pending && localModelPresent()) {
        const resolved = await resolveLocalDevice('auto');
        setting = resolved.setting;
        diagnostics.benchmark = resolved.benchmark;
        diagnostics.reason = resolved.warning;
      }
      try { vectors=await generate(root,index,previous,selected(setting),diagnostics); }
      catch (error) {
        if (!error.inferenceFailed || setting.preference !== 'auto' || setting.device === 'cpu') throw error;
        // Never mix providers within a generation. Rebuild under the CPU space.
        diagnostics.reason = setting.device + ' failed, using CPU: ' + error.message;
        diagnostics.encoded = 0;
        setting = {...setting,device:'cpu'};
        vectors=await generate(root,index,previous,selected(setting),diagnostics);
      }
      diagnostics.device=setting.device;
    }
    catch (e) {
      // A setup switch must not commit an incomplete replacement index.
      if (setup) throw e;
      diagnostics.mode='basic'; diagnostics.reason=e.message;
    }
  } else if (dropVectors && setting.mode==='local') {
    diagnostics.mode='basic'; diagnostics.reason='Vector data explicitly removed';
  }
  diagnostics.vectors=vectors?.hashes.length ?? 0;
  setup?.beforePublish();
  const changed=index!==previous || previous?.vectors!==vectors;
  if (changed) {
    // Keep changing headers before the immutable, checksummed content.
    const {vectors:oldVectors,vectorDigest:oldDigest,...content}=index;
    const snapshot={vectors,vectorDigest:vectors && hash(JSON.stringify(vectors)),
      ...content,generatedAt:new Date().toISOString()};
    replaceLocalFile(root,dir+'index.json',Buffer.from(JSON.stringify(snapshot)+'\n'));
  }
  if (!setup && vectors && setting !== original) saveSelection(root,setting);
  // Recover abandoned staging files and retire previous generations under the writer lock.
  for (const name of retiredFiles(root, vectors)) {
    fs.unlinkSync(localPath(root,dir+name,{kind:'file'}));
  }
  return {changed,diagnostics};
}

// Shared with migration preview so it describes the writer's exact cleanup scope.
export function retiredFiles(root, vectors) {
  const directory=localPath(root,dir.slice(0,-1),{kind:'directory',allowMissing:true});
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory,{withFileTypes:true})
    .filter(file=>file.isFile() && file.name!==vectors?.digest+'.f32' &&
      /^(?:[a-f0-9]{64}\.f32|\.orca-memory-[a-f0-9-]+\.tmp)$/.test(file.name))
    .map(file=>file.name);
}
