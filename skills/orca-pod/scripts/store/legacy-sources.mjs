import {execFileSync} from 'node:child_process';
import {localPath} from '../memory-files.mjs';

// A historical file citation has no trusted content hash. Even an exact
// Git rename is a lead for the reviewer, never a new evidence binding.
function presence(root,file) {
  if (/(^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|credentials|id_rsa)(?:\/|$)|\.(?:pem|p12|key)$/i.test(file)) return 'excluded';
  try { localPath(root,file,{kind:'file'}); return 'present-unverified'; }
  catch(e) { return e.code==='ENOENT'?'missing':'excluded'; }
}

export function legacyLookup(ctx,remaining) {
  const paths=new Map(), commits=new Map();
  function git(...args) {
    const ms=remaining();
    if(ms<1) throw Error('Budget exhausted');
    return execFileSync('git',['--literal-pathspecs','--no-replace-objects',...args],{
      cwd:ctx.root,encoding:'utf8',timeout:Math.min(1500,Math.ceil(ms)),maxBuffer:1024*1024,
      stdio:['ignore','pipe','ignore'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}
    });
  }
  function inspect(source) {
    const status=presence(ctx.root,source);
    if(status!=='missing') return {source,status};
    if(!ctx.commonDir||!ctx.revision) return {source,status:'no-history'};
    try {
      // Filtering a rename diff by its old name loses the destination.
      // Locate the removal with a literal path, then inspect that transition.
      const commit=git('log','-1','--no-renames','--no-ext-diff','--no-textconv','--diff-filter=D',
        '--format=%H',ctx.revision,'--',source).trim();
      if(!/^[a-f0-9]{40,64}$/.test(commit)) return {source,status:'unresolved'};
      if(!commits.has(commit)) {
        const fields=git('diff-tree','--no-commit-id','--no-ext-diff','--no-textconv','-r','-M','-l200',
          '--diff-filter=R','--name-status','-z',commit+'^1',commit).split('\0');
        const moves=new Map();
        for(let i=0;i+2<fields.length;i+=3) {
          if(/^R\d+$/.test(fields[i])) moves.set(fields[i+1],fields[i+2]);
        }
        commits.set(commit,moves);
      }
      const candidate=commits.get(commit).get(source);
      if(candidate && presence(ctx.root,candidate)==='present-unverified')
        return {source,status:'rename-candidate',candidate,commit};
      return {source,status:'unresolved',commit};
    } catch { return {source,status:'inspection-incomplete'}; }
  }
  return source=>{
    if(!paths.has(source)) paths.set(source,inspect(source));
    return paths.get(source);
  };
}
