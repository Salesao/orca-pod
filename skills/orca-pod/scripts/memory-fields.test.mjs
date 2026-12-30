import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateRecord } from './memory-format.mjs';
import { buildIndex, collectCorpus } from './memory-index.mjs';
import { searchRanked } from './memory-rank.mjs';

function project(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'orca-record-fields-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const records = join(root, '.orca-pod/memory/records');
  fs.mkdirSync(records, {recursive: true});
  fs.mkdirSync(join(root, 'src'));
  fs.writeFileSync(join(root, 'src/isolatedPathQ7.java'), 'class Gateway {}');
  fs.writeFileSync(join(root, 'verificationZ9.md'), 'FINAL_APPROVED');
  const existingRecords = [];
  return {
    add(taskId, value, extra = {}) {
      const record = {
        schemaVersion: 1, taskId, title: 'Gateway policy', summary: 'Network configuration',
        mode: 'standalone', outcome: 'completed', verification: 'self-checked',
        tags: ['network', 'android', 'v2'], supersedes: [],
        recordedAt: '2026-03-01T10:00:00.000Z',
        items: [{kind: 'fact', basis: 'observed', text: 'timeout = ' + value, sources: [
          {kind: 'file', path: 'src/isolatedPathQ7.java', note: 'Implementation'},
          {kind: 'conversation', reference: 'session-ZQ-4321', note: 'Decision'}
        ]}],
        ...extra
      };
      existingRecords.push(record);
      fs.writeFileSync(join(records, taskId + '.json'), JSON.stringify(record, null, 2).replaceAll('\n', '\r\n'));
    },
    index() {
      for (const record of existingRecords) {
        assert.deepEqual(validateRecord(record, {root, existingRecords, historical: true}).errors, []);
      }
      return buildIndex(collectCorpus(root));
    }
  };
}

test('Basic finds original task ID and evidence references with exact JSON field citations', t => {
  const {add, index} = project(t);
  add('uniqueTaskF7', '5s', {
    mode: 'pipeline', verification: 'reviewed',
    pipeline: {planVersion: 'v1', stage: 'final', reviewMode: 'full', finalStage: true,
      verdict: 'FINAL_APPROVED', report: 'verificationZ9.md'}
  });
  const idx = index();
  for (const [value, field] of [
    ['uniqueTaskF7', 'taskId'],
    ['verificationZ9.md', 'pipeline.report'],
    ['src/isolatedPathQ7.java', 'items[0].sources[0].path'],
    ['session-ZQ-4321', 'items[0].sources[1].reference']
  ]) {
    const [hit] = searchRanked(idx, value);
    assert.equal(hit?.id, 'record:uniqueTaskF7', field);
    assert.equal(hit.exact, 1);
    const {citation} = hit;
    assert.equal(citation.field, field);
    assert.equal(citation.quote, JSON.stringify(value));
    assert.equal(citation.start, citation.end);
    assert.ok(idx.sources[0].text.split('\r\n')[citation.start - 1].includes(citation.quote));
  }
});

test('blocked, partial and unchecked successors cannot hide contradictory evidence', t => {
  const {add, index} = project(t);
  add('a', '5s');
  add('b', '8s');
  for (const [taskId, status] of [
    ['stop', {outcome: 'blocked'}], ['draft', {outcome: 'partial'}],
    ['pending', {verification: 'not-checked'}]
  ]) {
    add(taskId, '8s', {supersedes: ['a'], ...status});
    const {conflicts} = index();
    assert.deepEqual(conflicts.map(c => [c.left.id, c.right.id]), [['record:a', 'record:b']]);
  }
  add('resolved', '8s', {supersedes: ['draft']});
  const idx = index();
  assert.equal(idx.conflicts.length, 0);
  assert.ok(idx.topics[0].facts.some(f => f.evidence.some(e => e.id === 'record:a')));
});

test('cyclic replacements retain conflicting values when neither version can win', t => {
  const {add, index} = project(t);
  add('a', '5s', {supersedes: ['b']});
  add('b', '8s', {supersedes: ['a']});
  const idx = index();
  assert.ok(searchRanked(idx, 'timeout').every(r => r.decision.uncertain));
  assert.deepEqual(idx.conflicts.map(c => [c.left.id, c.right.id]), [['record:a', 'record:b']]);
});

test('a tag-only match cites the actual JSON string and original line', t => {
  const {add, index} = project(t);
  add('a', '5s', {tags:['network', 'onlyTagX94', 'android', 'v1']});
  const idx = index();
  for (const q of ['onlyTagX94', 'onlyTagX94 other']) {
    const [hit] = searchRanked(idx, q);
    const {citation} = hit;
    assert.equal(citation.field, 'tags[1]');
    assert.equal(citation.quote, '"onlyTagX94"');
    assert.equal(citation.start, citation.end);
    assert.ok(idx.sources[0].text.split('\r\n')[citation.start - 1].includes(citation.quote));
  }
});

test('repeated evidence in a record keeps both fields but only one conflict per value pair', t => {
  const {add, index} = project(t);
  add('a', '5s');
  const item = {kind:'fact',basis:'observed',text:'timeout = 8s',
    sources:[{kind:'file',path:'src/isolatedPathQ7.java',note:'Test'}]};
  add('b', '8s', {items:[item,item]});
  const idx = index();
  assert.equal(idx.conflicts.length, 1);
  assert.deepEqual(idx.topics[0].facts[1].evidence.map(e=>e.field), ['items[0].text','items[1].text']);
});
