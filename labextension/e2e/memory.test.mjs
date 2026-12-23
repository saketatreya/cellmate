// Experiment memory: the run registry, findings tied to evidence, the digest, project search.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { srcOf, start } from './harness.mjs';

let h;
before(async () => {
  h = await start({ scenario: 'memory.py', notebook: 'sweep' });
});
after(() => h?.stop());

const readJsonl = rel =>
  fs
    .readFileSync(path.join(h.proj, rel), 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
const lastNote = async re => {
  await h.save();
  return h.readNb().cells.map(srcOf).filter(s => re.test(s)).pop() || '';
};

test('runs and a finding with evidence are logged to .cellmate/', async () => {
  await h.ask('experiment first lr 0.1');
  await h.ask('experiment lr 0.01');
  const runs = readJsonl('.cellmate/runs.jsonl');
  assert.deepEqual(runs.map(r => r.name), ['lr=0.1', 'lr=0.01']);
  assert.equal(runs[1].metrics.val_acc, 0.94);
  assert.equal(runs[0].notebook, 'sweep.ipynb');
  assert.ok(runs[0].cell_id, 'linked to the cell that ran');
  const [f] = readJsonl('.cellmate/findings.jsonl');
  assert.match(f.note, /smaller learning rate helps/);
  assert.equal(f.evidence.length, 1);
  assert.match(f.evidence[0].hash, /^[0-9a-f]{8}$/);
  assert.match(fs.readFileSync(path.join(h.proj, '.cellmate/notes.md'), 'utf8'), /smaller learning rate helps.*evidence: sweep\.ipynb \[1\]/);
});

test('the Drawer lists runs (best marked) and findings', async () => {
  await h.drawerTab('Project');
  assert.equal(await h.page.locator('.mate-run').count(), 2);
  assert.equal((await h.page.locator('.mate-run-best').first().textContent()).trim(), '0.94');
  assert.match(await h.page.locator('.mate-finding').first().textContent(), /Result.*smaller learning rate helps/);
});

test('ticking two runs compares what differs', async () => {
  const boxes = h.page.locator('.mate-run-check');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  const table = await h.page.locator('.mate-compare-table').textContent();
  assert.match(table, /Config \(what differs\)lr0\.10\.01/);
  assert.doesNotMatch(table, /seed/);
  assert.match(table, /val_acc ↑0\.850\.94/);
  await h.shot('runs-compare');
});

test('changing the evidence cell flags the finding', async () => {
  // the researcher edits the cited cell and re-runs it with a different result
  const cell = h.page.locator('.jp-CodeCell', { has: h.page.locator('.cm-line', { hasText: /^acc = 0\.85$/ }) }).first();
  await cell.locator('.cm-content').click();
  await h.page.keyboard.press('Control+a');
  await h.page.keyboard.type('acc = 0.5\nacc');
  await h.page.keyboard.press('Shift+Enter');
  await h.page.waitForTimeout(2500);
  assert.equal(readJsonl('.cellmate/findings.jsonl')[0].status, 'changed');
  await h.drawerTab('Project');
  assert.match(await h.page.locator('.mate-finding').first().textContent(), /evidence changed/);
  await h.shot('finding-flagged');
  await h.page.keyboard.press('Control+Shift+L');
});

test('a new conversation starts with the project memory, flags included', async () => {
  await h.send('/reset');
  await h.page.waitForTimeout(800);
  await h.ask('what do we know so far?');
  assert.match(await lastNote(/MEMORY=/), /MEMORY=True FLAGGED=True BEST=True/);
});

test('search_project finds findings, runs and saved notebook cells', async () => {
  await h.ask('search learning rate');
  assert.match(await lastNote(/SEARCH:/), /\[finding\] finding \w+ \(sweep\.ipynb\): A smaller learning rate helps/);
  await h.ask('search lr 0.01');
  const note = await lastNote(/SEARCH:.*lr/);
  assert.match(note, /\[run\] run \w+ \(sweep\.ipynb\)/);
  assert.match(note, /\[request\] sweep\.ipynb cell \d+/);
});

test('no page errors', () => {
  assert.deepEqual(h.errors, []);
});
