// /clean: tidy a messy notebook in place, Undo it, run it from the palette, and reset the agent.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { role, srcOf, start } from './harness.mjs';

function salesCsv() {
  const base = { West: 120, South: 100, East: 95, North: 80 };
  const rows = ['month,region,revenue'];
  for (let i = 0; i < 36; i++) {
    const y = 2023 + Math.floor(i / 12);
    const mo = (i % 12) + 1;
    for (const [r, b] of Object.entries(base)) {
      rows.push(`${y}-${String(mo).padStart(2, '0')}-01,${r},${(b + i - (mo === 1 ? 12 : 0)).toFixed(1)}`);
    }
  }
  return rows.join('\n') + '\n';
}

let h;
let cellsBefore = 0;
before(async () => {
  h = await start({ scenario: 'cleanup.py', notebook: 'revenue', files: { 'sales.csv': salesCsv() } });
  await h.page.evaluate(() => {
    window.__sawReview = 0;
    new MutationObserver(ms => {
      for (const m of ms) {
        for (const n of m.addedNodes) {
          if (n.nodeType === 1 && (n.matches?.('.mate-bar-review') || n.querySelector?.('.mate-bar-review'))) {
            window.__sawReview++;
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
});
after(() => h?.stop());

test('five messy turns are recorded', async () => {
  for (const t of ['Load sales.csv', 'Total revenue by region', 'fix the column name', 'Show the head of the data', 'Plot the monthly revenue per region']) {
    await h.ask(t);
  }
  await h.closeToasts();
  await h.save();
  const nb = h.readNb();
  cellsBefore = nb.cells.length;
  assert.equal(nb.cells.filter(c => role(c) === 'prompt').length, 5);
});

test('the Drawer has a Clean up button', async () => {
  await h.openDrawer();
  assert.equal(await h.page.locator('.mate-drawer-actions button', { hasText: 'Clean up' }).count(), 1);
  await h.page.keyboard.press('Control+Shift+L');
});

test('/clean tidies the notebook without per-cell confirmations', async () => {
  await h.send('/clean');
  const toast = await h.waitToast('Cleaned up');
  assert.match(toast, /Cleaned up: \d+ → \d+ cells\. Removed the failed groupby/);
  assert.doesNotMatch(toast, /Let me read/, "the agent's earlier chatter isn't in the toast");
  assert.equal(await h.page.evaluate(() => window.__sawReview), 0);
  await h.page.locator('.Toastify__toast', { hasText: 'Cleaned up' }).locator('button', { hasText: 'What changed' }).click();
  const dlg = await h.page.locator('.jp-Dialog .mate-cleanup-summary').textContent();
  assert.match(dlg.trim(), /and added a title\.$/);
  await h.page.locator('.jp-Dialog button', { hasText: 'Close' }).click();
  await h.page.waitForTimeout(400);
  assert.equal(await h.page.locator('.Toastify__toast', { hasText: 'Cleaned up' }).count(), 1, 'toast stays open');
});

test('the cleaned notebook is tidy and keeps its results', async () => {
  await h.save();
  const nb = h.readNb();
  const srcs = nb.cells.map(srcOf);
  assert.ok(!nb.cells.some(c => role(c) === 'prompt'), 'request cells removed');
  const leftover = nb.cells.map(c => c.metadata?.cellmate).filter(m => m && Object.keys(m).some(k => !['helper', 'helper_folded', 'telemetry'].includes(k)));
  assert.deepEqual(leftover, [], 'no turn bookkeeping left');
  assert.ok(!srcs.some(s => s.includes('regoin') || s.trim() === 'sales.head()' || s.includes('First rows')));
  assert.ok(srcs[0].startsWith('# Regional revenue') && nb.cells[0].cell_type === 'markdown');
  assert.ok(srcs.some(s => s.startsWith('import matplotlib.pyplot as plt\nimport pandas as pd')));
  assert.ok(srcs.some(s => s.includes('plt.subplots')) && srcs.some(s => s.includes('sort_values')));
  assert.ok(!nb.metadata?.cellmate?.sessions, 'agent session cleared');
  assert.ok(nb.cells.length < cellsBefore);
  const calls = h.callsSince(/Clean-up request/);
  assert.deepEqual(calls.filter(c => c.error), []);
  const deletes = calls.filter(c => c.tool === 'delete_cell');
  assert.equal(deletes.length, 4);
  assert.ok(deletes.every(d => !/declined|kept/.test(d.result)));
});

test('Undo puts back the exact notebook', async () => {
  await h.page.locator('.Toastify__toast', { hasText: 'Cleaned up' }).locator('button', { hasText: /^Undo$/ }).click();
  await h.page.waitForTimeout(1500);
  await h.save();
  const nb = h.readNb();
  assert.equal(nb.cells.length, cellsBefore);
  assert.equal(nb.cells.filter(c => role(c) === 'prompt').length, 5);
  assert.ok(!nb.cells.some(c => /^Clean up this notebook/.test(srcOf(c))));
  await h.closeToasts();
});

test('Clean up notebook from the command palette', async () => {
  await h.page.keyboard.press('Control+Shift+C');
  await h.page.waitForTimeout(500);
  await h.page.keyboard.type('Clean up notebook');
  await h.page.waitForTimeout(500);
  const item = h.page.locator('.lm-CommandPalette-item', { hasText: 'Clean up notebook' });
  assert.ok((await item.count()) >= 1);
  await item.first().click();
  assert.match(await h.waitToast('Cleaned up'), /Cleaned up/);
  await h.closeToasts();
});

test('the next turn starts a fresh conversation that knows about the clean-up', async () => {
  await h.ask('echo context');
  await h.save();
  const last = h.readNb().cells.map(srcOf).filter(s => s.includes('CLEANED=')).pop() || '';
  assert.match(last, /CLEANED=True REWOUND=False/);
  assert.equal(h.turns().at(-1).resumed, null);
});

test('picking /clean from a partial puts it in the line for instructions instead of running it', async () => {
  const turns = h.turns().length;
  await h.input.click();
  await h.input.fill('');
  await h.page.keyboard.type('/cle');
  await h.page.waitForSelector('.mate-mentions:not([hidden]) .mate-mention-item', { timeout: 5000 });
  await h.page.keyboard.press('Enter');
  assert.equal(await h.input.inputValue(), '/clean ');
  await h.page.waitForTimeout(800);
  assert.equal(h.turns().length, turns, 'nothing ran');
  await h.input.fill('');
});
