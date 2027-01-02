// Context, inference and maintenance have independent lifetimes and quotas.
// The ONNX provider is pinned to sequential execution on one CPU thread.
const groups = {
  context: {
    tokens: [128, 65536], agent: [128, 4000000], task: [128, 16000000]
  },
  resources: {
    ramMiB: [512, 8192], threads: [1, 1], queue: [1, 256], cacheMiB: [0, 128],
    waitMs: [100, 120000], idleMs: [100, 600000], scan: [1, 1000000], encode: [0, 4096]
  },
  maintenance: {
    timeMs: [100, 600000], tokens: [128, 65536], objects: [1, 100000], operations: [1, 10000]
  }
};
export const profileLimits = groups;
const tuples = {
  context: {
    Minimal: [1536, 16384, 65536],
    Balanced: [4096, 65536, 262144],
    Extended: [12288, 262144, 1048576]
  },
  resources: {
    Eco: [768, 1, 8, 2, 10000, 5000, 10000, 16],
    Balanced: [1024, 1, 32, 8, 30000, 30000, 100000, 128],
    Performance: [1536, 1, 64, 32, 60000, 120000, 500000, 512]
  },
  maintenance: {
    Light: [3000, 2048, 100, 20],
    Balanced: [20000, 8192, 1000, 100],
    Deep: [120000, 32768, 10000, 500]
  }
};
export const profileDefaults = Object.fromEntries(Object.entries(tuples).map(([group, rows]) =>
  [group, Object.fromEntries(Object.entries(rows).map(([name, values]) =>
    [name, Object.fromEntries(Object.keys(groups[group]).map((key,i) => [key, values[i]]))]))]));

export function profiles(input = {}) {
  const result = {};
  for (const [group, constraints] of Object.entries(groups)) {
    const name = input[group] ?? 'Balanced';
    const custom = 'custom' + group[0].toUpperCase() + group.slice(1);
    const values = name === 'Custom' ? input[custom]
      : typeof name === 'string' && Object.hasOwn(profileDefaults[group],name) && profileDefaults[group][name];
    if (!values || typeof values !== 'object' ||
        Object.keys(values).some(key => !Object.hasOwn(constraints, key))) {
      throw new Error('Invalid memory profile: ' + group);
    }
    const normalized = {};
    for (const [key,[min,max]] of Object.entries(constraints)) {
      const n = values[key];
      if (!Number.isSafeInteger(n) || n < min || n > max) {
        throw new Error('Invalid ' + custom + '.' + key + ' (' + min + '..' + max + ')');
      }
      normalized[key] = n;
    }
    result[group] = name;
    result[custom] = normalized;
  }
  const {tokens, agent, task} = result.customContext;
  if (tokens > agent || agent > task) throw new Error('Expected tokens <= agent <= task');
  return result;
}
