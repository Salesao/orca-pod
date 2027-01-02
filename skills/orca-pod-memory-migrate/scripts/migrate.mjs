#!/usr/bin/env node
import fs from 'node:fs';
import { probe } from '../../orca-pod/scripts/store/project.mjs';
import { previewMigration } from '../../orca-pod/scripts/store/migrate-inventory.mjs';
import { request } from '../../orca-pod/scripts/store/client.mjs';

const usage='Usage: migrate.mjs [--preview | --apply [--annotations -]]';
try {
  const [flag='--preview',option,stdin,...extra]=process.argv.slice(2);
  if (flag==='--help') console.log(usage);
  else {
    if (!['--preview','--apply'].includes(flag) || extra.length ||
      (option!==undefined && !(flag==='--apply' && option==='--annotations' && stdin==='-'))) throw Error(usage);
    probe();
    const cwd=process.cwd();
    const preview=previewMigration(cwd);
    if (flag==='--preview') console.log(JSON.stringify(preview,null,2));
    else {
      if (preview.occupied) throw Error('Memory lock is occupied. Stop the old writer before retrying.');
      if (preview.blocked) throw Error('Manual edits in project-memory block. Resolve with --preview before migration.');
      if (!preview.resume && !preview.trees.length && preview.phase!=='complete') throw Error('No legacy memory found.');
      const annotations=option ? JSON.parse(fs.readFileSync(0,'utf8')) : [];
      if (!Array.isArray(annotations)) throw Error('Expected an array of source mappings');
      const result=await request(cwd,{command:'migrate',apply:true,annotations});
      console.log(JSON.stringify(result,null,2));
    }
  }
} catch (error) {
  console.error('MEMORY MIGRATION ERROR: '+error.message);
  process.exitCode=1;
}
