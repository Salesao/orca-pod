#!/usr/bin/env node
// Full setup only. The browser hands the selection to the same agent that
// saves the YAML. A stale form must not start a download or switch worktrees.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {configLocation, projectLocation} from '../../orca-pod/scripts/config-location.mjs';
import {listProfiles, parsePipelineYaml} from '../../orca-pod/scripts/pipeline-config.mjs';
import {projectRoot, readLocalFile} from '../../orca-pod/scripts/memory-files.mjs';
import {ensureLocalModel, localModelPresent, modeSetting, readSelection, resolveLocalDevice} from '../../orca-pod/scripts/memory-model.mjs';
import {deviceInventory, hardwareKey} from '../../orca-pod/scripts/memory-devices.mjs';
import {cachedBenchmark} from '../../orca-pod/scripts/memory-benchmark.mjs';

import {resolveProject} from '../../orca-pod/scripts/store/project.mjs';
import {request} from '../../orca-pod/scripts/store/client.mjs';
import {profiles as normalize,profileDefaults,profileLimits} from '../../orca-pod/scripts/store/search-profiles.mjs';
import {randomUUID} from 'node:crypto';

async function selection(root) {
  const {binding}=resolveProject(root);
  const state=await request(root,{command:'status',expectedBinding:binding});
  const current=state.result?.setting || readSelection(root,state.status==='new' ? binding : undefined);
  return {state,current,binding,generation:state.result?.generation??1};
}
export async function memoryPrefill(root) {
  const {state,current,binding,generation}=await selection(root);
  const inventory = deviceInventory();
  const cached = cachedBenchmark(inventory);
  return {current, inventory, binding, generation, data:{
    profiles:state.result?.profiles||normalize(),profileDefaults,profileLimits,
    projectDefault:state.result?.projectDefault,worktreeOverride:state.result?.worktreeOverride,
    status:state.migrationRequired?'MIGRATION_REQUIRED':state.status,wiki:state.result?.wiki,
    mode:current.mode, installed:localModelPresent(), device:current.preference ?? 'auto',
    devices:inventory.devices.map(({id,name})=>({id,name})), discoveryFailed:inventory.discoveryFailed,
    recommended:cached?.device, selected:current.pending ? undefined : current.device
  }};
}

// A consistency check, not an authorization token. Bind the mode to the
// exact saved YAML and the original selection, even with a shared config.
export function memoryReceipt(root, previous, mode, yaml, device = mode === 'local' ? 'auto' : undefined, inventory, profiles, previousProfiles, binding=resolveProject(root).binding, generation=1) {
  const hardware = device?.startsWith('dml:') ? hardwareKey(inventory) : null;
  return createHash('sha256').update(JSON.stringify([projectRoot(root), binding, generation, previous, normalize(previousProfiles), mode, yaml, device, hardware,profiles?normalize(profiles):null])).digest('hex');
}

async function checkSaved(location, mode, receipt, device, inventory, limits) {
  const {worktreeRoot, worktreePath, mainRoot, activePath} = location;
  const configRoot = activePath === worktreePath ? worktreeRoot : mainRoot;
  const yaml = readLocalFile(configRoot, '.orca-pod/orca-pod.yaml').toString('utf8');
  const {current,state,binding,generation}=await selection(worktreeRoot);
  if(state.migrationRequired) throw Error('MIGRATION_REQUIRED: run orca-pod-memory-migrate outside setup');
  if (memoryReceipt(worktreeRoot, current, mode, yaml, device, inventory, limits, state.result?.profiles, binding, generation) !== receipt) {
    throw new Error('Project, saved YAML or memory selection changed. Reopen setup.');
  }
  const {profiles} = listProfiles(parsePipelineYaml(yaml));
  if (!profiles.length || profiles.some(p => !p.valid)) throw new Error('Invalid saved profiles');
  return {current,state,binding,generation};
}

export async function applySetupMemory(cwd, mode, receipt, device = mode === 'local' ? 'auto' : undefined, limits) {
  const initial = modeSetting(mode);
  const inventory = mode === 'local' ? deviceInventory() : null;
  if (mode === 'basic' ? device !== undefined : device !== 'auto' && !inventory.devices.some(d=>d.id===device)) {
    throw new Error('Invalid or unavailable memory device. Reopen setup.');
  }
  const locate = () => configLocation(projectLocation(cwd));
  const location = locate();
  const root = projectRoot(location.worktreeRoot);
  const verify=()=>checkSaved(locate(),mode,receipt,device,inventory,limits);
  const {state:before}=await verify();
  const model=mode==='local'?await ensureLocalModel():undefined;
  const {setting,...info}=mode==='local'?await resolveLocalDevice(device,inventory):{setting:initial};
  const {state,binding,generation}=await verify();
  if(before.result?.generation!==state.result?.generation) throw Error('Project changed. Reopen setup.');
  await request(root,{command:'init',setting,profiles:limits,operationId:randomUUID(),
    generation,expectedBinding:binding,expectedSetting:state.result?.setting||{mode:'basic'},expectedProfiles:state.result?.profiles||normalize()});
  const result=await request(root,{command:'sync',indexOnly:true,expectedBinding:binding,generation});
  const {result:status}=await request(root,{command:'status',expectedBinding:binding});
  return {status:'ready',mode,model,device:setting.device,preference:setting.preference,...info,
    index:before.result && !result.diagnostics.encoded?'unchanged':'updated',vectors:status.vectors,
    encoded:result.diagnostics.encoded||0,profiles:status.profiles,wiki:status.wiki,diagnostics:result.diagnostics};
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args=process.argv.slice(2);
    const flag=args.indexOf('--profiles');
    let limits;
    if(flag>=0) {
      const [,token]=args.splice(flag,2);
      if (!token || !/^[a-zA-Z0-9_-]+$/.test(token)) throw new Error('Expected the profile token returned by the form after --profiles');
      limits=normalize(JSON.parse(Buffer.from(token,'base64url').toString('utf8')));
    }
    const [mode, receipt, device, ...extra] = args;
    if (extra.length || !/^[0-9a-f]{64}$/.test(receipt ?? '')) {
      throw new Error('Usage: setup-memory.mjs basic|local <receipt from submitted setup> [device] [--profiles <profileToken>]');
    }
    console.log(JSON.stringify(await applySetupMemory(process.cwd(), mode, receipt, device, limits)));
  } catch (error) {
    console.error('MEMORY SETUP ERROR: ' + error.message);
    process.exitCode = 1;
  }
}
