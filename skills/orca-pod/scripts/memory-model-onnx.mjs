import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker, workerData, parentPort } from 'node:worker_threads';
import { providerOptions } from './memory-devices.mjs';

export function normalize(values, dimensions) {
  if (values?.length !== dimensions) throw new Error('Embedding dimension mismatch');
  // JSON encoders sometimes turn invalid numeric elements into null.
  // Float32Array.from alone would silently coerce them to zero.
  if (!values.every(Number.isFinite)) throw new Error('Non-finite embedding value');
  const vector = Float32Array.from(values);
  let norm = 0;
  for (const v of vector) norm += v * v;
  if (!Number.isFinite(norm) || norm <= 0) throw new Error('Invalid embedding norm');
  norm = Math.sqrt(norm);
  for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  return vector;
}

const load = runtime => createRequire(path.join(runtime, 'package.json'));

// Run once at import. Reuse the pinned weight bytes as external tensor data:
// ORT can map them directly instead of copying the entire model into RAM.
// No graph edit is accepted until its serialized hash matches the catalog.
export function prepareGraph(profile, directory, runtime) {
  const { onnx } = load(runtime)('onnx-proto');
  const filename = path.join(directory, profile.file);
  const bytes = fs.readFileSync(filename);
  const model = onnx.ModelProto.decode(bytes);
  const graph = model.graph;
  for (const tensor of graph.initializer) {
    if (tensor.rawData.length < 10000) continue;
    if (tensor.rawData.buffer !== bytes.buffer) throw new Error('Unexpected ONNX tensor storage');
    tensor.dataLocation = onnx.TensorProto.DataLocation.EXTERNAL;
    const metadata = {
      location: path.basename(filename), offset: String(tensor.rawData.byteOffset - bytes.byteOffset),
      length: String(tensor.rawData.length)
    };
    tensor.externalData = Object.entries(metadata).map(([key, value]) => ({key, value}));
    delete tensor.rawData;
  }
  fs.writeFileSync(filename + '.thin', onnx.ModelProto.encode(model).finish(), {flag: 'wx'});
}

async function serve({profile, runtime}) {
  const require = load(runtime);
  const ort = require('onnxruntime-node');
  const provider = profile.device.split(':')[0];
  if (!ort.listSupportedBackends().some(b => b.name === provider && b.bundled)) {
    throw new Error('ONNX provider unavailable');
  }
  const {Tokenizer} = require('@huggingface/tokenizers');
  const read = file => JSON.parse(fs.readFileSync(path.join(profile.directory, file), 'utf8'));
  const tokenizer = new Tokenizer(read('tokenizer.json'), read('tokenizer_config.json'));
  const session = await ort.InferenceSession.create(path.join(profile.directory, profile.file + '.thin'), {
    ...providerOptions(profile.device), intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: 'sequential',
    enableCpuMemArena: false, graphOptimizationLevel: 'all', logSeverityLevel: 3,
    extra: { session: { intra_op: {allow_spinning: '0'}, inter_op: {allow_spinning: '0'}, disable_prepacking: '1' } }
  });
  const d = profile.dimensions;
  const maxTokens = 512;
  async function encode(text) {
    const { ids, attention_mask: mask } = tokenizer.encode(text);
    const n = ids.length;
    if (n > maxTokens) return { error: 'Input exceeds tokenizer limit' };
    const feeds = {};
    for (const name of session.inputNames) {
      const values = name === 'input_ids' ? ids : name === 'attention_mask' ? mask : new Array(n).fill(0);
      feeds[name] = new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, n]);
    }
    const result = await session.run(feeds);
    const output = result[session.outputNames[0]];
    try {
      if (output.dims.join(',') !== [1, n, d].join(',')) return {error: 'Unexpected encoder shape'};
      const values = output.data;
      const mean = new Float32Array(d);
      let count = 0;
      for (let i = 0; i < n; i++) {
        if (!mask[i]) continue;
        count++;
        for (let j = 0; j < d; j++) mean[j] += values[i * d + j];
      }
      for (let j = 0; j < d; j++) mean[j] /= count;
      return {tokens: n, vector: normalize(mean, d)};
    } finally { output.dispose(); }
  }
  parentPort.on('message', async text => {
    try {
      if (text === null) {
        await session.release();
        parentPort.postMessage({});
        parentPort.close();
      } else {
        const response = await encode(text);
        parentPort.postMessage(response, response.vector ? [response.vector.buffer] : []);
      }
    } catch { parentPort.postMessage({error: 'ONNX inference failed'}); }
  });
  parentPort.postMessage({});
}

// A worker allows timeouts and releases the tokenizer heap on session close.
// A single request can be in flight, with no background queue or busy waiting.
export async function openONNX(profile, runtime) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: {orcaONNX: true, profile, runtime}, execArgv: []
  });
  let active, stopped = false;
  worker.on('error', () => active?.({error: 'ONNX runtime unavailable'}));
  worker.on('exit', () => {
    stopped = true;
    active?.({error: 'ONNX worker exited'});
  });
  worker.on('message', result => active?.(result));
  const stats = {queries: 0, documents: 0, maxTokens: 0};
  function send(text) {
    return new Promise((resolve, reject) => {
      if (stopped) return reject(new Error('ONNX session closed'));
      const timer = setTimeout(() => {
        worker.terminate();
        reject(new Error('ONNX timeout'));
      }, 60000);
      active = result => {
        clearTimeout(timer);
        active = undefined;
        if (result.error) reject(new Error(result.error)); else resolve(result);
      };
      if (text !== undefined) worker.postMessage(text);
    });
  }
  try { await send(); } catch (error) {
    await worker.terminate();
    throw error;
  }
  return {
    stats,
    async encode(text, kind) {
      const {tokens, vector} = await send(text);
      stats[kind === 'query' ? 'queries' : 'documents']++;
      stats.maxTokens = Math.max(stats.maxTokens, tokens);
      return vector;
    },
    async close() {
      try { if (!stopped) await send(null); } finally { await worker.terminate(); }
    }
  };
}

if (workerData?.orcaONNX) {
  serve(workerData).catch(() => parentPort.postMessage({error: 'ONNX runtime or local graph unavailable'}));
}
