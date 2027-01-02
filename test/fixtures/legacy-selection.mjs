// Construct an on-disk v1.5 selection before testing the v2 read barrier.
// The production CLI must never be permitted to change a legacy selection.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join,sep} from 'node:path';
import {tmpdir} from 'node:os';

export function legacySelection(root,home,setting) {
  const base=fs.realpathSync(tmpdir())+sep;
  const path=fs.realpathSync(root);
  if(!path.startsWith(base)||!fs.realpathSync(join(home,'..')).startsWith(base)||
     !fs.existsSync(join(path,'.orca-pod','memory'))) throw Error('Temporary legacy fixtures only');
  const dir=join(home,'projects');
  fs.mkdirSync(dir,{recursive:true});
  const file=join(dir,createHash('sha256').update(path).digest('hex')+'.json');
  fs.writeFileSync(file,JSON.stringify(setting),{flag:'wx',mode:0o600});
  return file;
}
