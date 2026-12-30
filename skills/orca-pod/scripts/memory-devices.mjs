import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

// DirectML assigns deviceId in DXGI order. Never compact the indices when a
// software adapter or an adapter without DirectX 12 support is filtered out.
function windowsAdapters() {
  const script = fs.readFileSync(new URL('./memory-dxgi.ps1', import.meta.url), 'utf8');
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Preserve the C# string literals across the Windows command-line parser.
  const command = Buffer.from(script,'utf16le').toString('base64');
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    cwd: path.dirname(exe), windowsHide: true, encoding: 'utf8', timeout: 5000, maxBuffer: 65536
  });
  if (result.status !== 0) throw new Error('DXGI discovery unavailable');
  return JSON.parse(result.stdout.trim());
}

export function deviceInventory(platform = process.platform, enumerate = windowsAdapters) {
  const devices = [{id:'cpu', name:os.cpus()[0]?.model?.trim() || os.arch()}];
  let discoveryFailed = false;
  if (platform === 'darwin') devices.push({id:'coreml', name:'Apple Core ML'});
  if (platform === 'win32') {
    try {
      const adapters = enumerate();
      if (!Array.isArray(adapters)) throw new Error('Invalid DXGI inventory');
      for (const {index,name,vendor,device,subsystem,revision} of adapters) {
        if (!Number.isInteger(index) || index < 0 || index > 31 || typeof name !== 'string' || !name.trim()) continue;
        const id = 'dml:' + index;
        if (!devices.some(d => d.id === id)) devices.push({id, name:name.trim().slice(0,128),
          hardware:[vendor,device,subsystem,revision].join('-')});
      }
    } catch { discoveryFailed = true; }
  }
  return {devices, discoveryFailed};
}

export function hardwareKey(inventory) {
  return createHash('sha256').update(JSON.stringify([os.platform(),os.arch(),os.release(),
    os.cpus().length,process.versions.modules,inventory])).digest('hex');
}

export function providerOptions(device, platform = process.platform) {
  if (device === 'cpu') return {executionProviders:['cpu']};
  if (device === 'coreml' && platform === 'darwin') return {executionProviders:['coreml','cpu']};
  if (platform === 'win32' && typeof device === 'string' && /^dml:(?:[0-9]|[12][0-9]|3[01])$/.test(device)) {
    return {executionProviders:[{name:'dml', deviceId:Number(device.slice(4))},'cpu'], enableMemPattern:false};
  }
  throw new Error('Unsupported embedding profile device');
}

export function validDevice(device) {
  return typeof device === 'string' && /^(?:cpu|coreml|dml:(?:[0-9]|[12][0-9]|3[01]))$/.test(device);
}
