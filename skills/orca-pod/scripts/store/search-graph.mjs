import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {ensureGraphify} from '../graphify-runner.mjs';
import {localPath} from '../memory-files.mjs';
import {hash,keyFor} from './search-queue.mjs';

const active = new Map(), verified = new Map();
const key = ctx => keyFor([ctx.projectId,ctx.treeId]);

function revision(ctx) {
  const {root,branch,revision} = ctx;
  if (!ctx.commonDir) return null;
  const git = (...args)=>execFileSync('git',['-C',root,...args], {
    timeout:5000,encoding:'utf8',maxBuffer:2**20,stdio:['ignore','pipe','ignore']
  });
  const files = git('ls-files','--modified','--others','--exclude-standard','-z').split('\0');
  if (revision) {
    files.push(...git('diff','--cached','--name-only','-z',revision,'--').split('\0'));
    if (git('rev-parse','HEAD').trim() !== revision) return null;
  } else files.push(...git('ls-files','--cached','-z').split('\0'));
  if (branch && git('symbolic-ref','-q','--short','HEAD').trim() !== branch) return null;
  let remaining = 8*1048576;
  const changes = [];
  for (const file of [...new Set(files)].sort()) {
    if (!file || /^(graphify-out|\.orca-pod)\//.test(file)) continue;
    const full = localPath(root,file,{kind:'file',allowMissing:true});
    const info = fs.lstatSync(full,{throwIfNoEntry:false});
    if (info) remaining -= info.size;
    if (remaining < 0 || changes.length>=1024) return null;
    changes.push([file,info ? hash(fs.readFileSync(full)) : null]);
  }
  return keyFor([branch,revision,changes]);
}
const graphFile = root => localPath(root,'graphify-out/graph.json',{kind:'file'});
function identity(path) {
  const {dev,ino,size,mtimeNs,ctimeNs} = fs.statSync(path,{bigint:true});
  return [dev,ino,size,mtimeNs,ctimeNs].join('/');
}

export function updateGraph(ctx,{timeoutMs}={}) {
  if (ctx.snapshot!=null || ctx.changesOnly || /review|chief/.test(ctx.role)) {
    return Promise.resolve({status:'frozen'});
  }
  const tree = key(ctx);
  if (!active.has(tree)) {
    const action = async () => {
      verified.delete(tree);
      try {
        const before = revision(ctx);
        const info = await ensureGraphify({cwd:ctx.root,timeoutMs});
        ctx.check?.();
        if (!before || before !== revision(ctx)) return {...info,status:'unverified'};
        verified.set(tree,{revision:before,file:identity(graphFile(ctx.root))});
        return info;
      } catch { return {status:'unavailable',reason:'Graphify update failed'}; }
      finally { active.delete(tree); }
    };
    active.set(tree,Promise.resolve().then(action));
  }
  return active.get(tree);
}

// The graph suggests candidate source paths only. Neither arbitrary graph
// labels nor snippets are exposed. A missing stamp never counts as evidence.
export function graphPaths(ctx,symbol,diagnostics) {
  diagnostics.graph='unavailable';
  if (!symbol || ctx.changesOnly || ctx.snapshot!=null) return [];
  try {
    const tree = key(ctx);
    const file = graphFile(ctx.root);
    diagnostics.graph='stale';
    const mark = verified.get(tree);
    if (!mark || active.has(tree) || mark.revision!==revision(ctx) || mark.file!==identity(file)) return [];
    if (fs.statSync(file).size>16*1048576) { diagnostics.graph='budget'; return []; }
    const graph = JSON.parse(fs.readFileSync(file,'utf8'));
    const matches = graph.nodes.filter(node=>[node.id,node.label,node.name].includes(symbol) ||
      (node._callable && node.label===symbol+'()')).slice(0,8);
    const ids = new Set(matches.map(node=>node.id));
    const neighbors = new Set();
    for (const {source,target} of graph.links ?? graph.edges) {
      if (ids.has(source)) neighbors.add(target);
      if (ids.has(target)) neighbors.add(source);
      if (neighbors.size>=16) break;
    }
    diagnostics.graph='structural';
    const files=new Map();
    for (const node of graph.nodes) {
      const direct=ids.has(node.id);
      if (!direct && !neighbors.has(node.id)) continue;
      const path=node.source_file ?? node.file;
      if (typeof path==='string' && path.length<=512 && (direct || !files.has(path))) files.set(path,direct);
    }
    return [...files].map(([path,direct])=>({path,direct}));
  } catch { return []; }
}
