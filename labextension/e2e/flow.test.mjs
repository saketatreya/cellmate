// Live staleness: cells whose inputs changed since they ran are flagged, re-runnable, and reported to the agent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { start } from './harness.mjs';

let h;
before(async () => {
  h = await start({ scenario: 'flow.py', notebook: 'flow', files: { 'data.csv': 'a\nb\n' } });
});
after(() => h?.stop());

/** The out-of-date tag text of the code cell whose source is exactly `src`, or ''. */
const tagOf = src =>
  h.page.evaluate(s => {
    const cell = [...document.querySelectorAll('.jp-CodeCell')].find(
      c => [...c.querySelectorAll('.cm-line')].map(l => l.textContent).join('\n') === s
    );
    return cell?.querySelector('.mate-flow-stale')?.textContent || '';
  }, src);

const rerunByKeyboard = async src => {
  const cell = h.page.locator('.jp-CodeCell', { has: h.page.locator('.cm-line', { hasText: new RegExp(`^${src}$`) }) }).first();
  await cell.locator('.cm-content').click();
  await h.page.keyboard.press('Shift+Enter');
  await h.page.waitForTimeout(1500);
};

test('nothing is out of date right after the cells ran', async () => {
  await h.ask('setup');
  for (const s of ['x = 1', 'y = x + 1\ny', 'z = y * 2\nz']) {
    assert.equal(await tagOf(s), '', s);
  }
});

test('re-running a cell flags the cells that read from it, and their readers', async () => {
  await rerunByKeyboard('x = 1');
  assert.match(await tagOf('y = x + 1\ny'), /Out of date: x changed by \[\d+\]/);
  assert.match(await tagOf('z = y * 2\nz'), /Out of date: uses y from \[\d+\]/);
  assert.equal(await tagOf('rows = open("data.csv").read().split()\nlen(rows)'), '', 'the file reader does not use x');
  await h.shot('out-of-date');
});

test('Re-run all clears them, top to bottom', async () => {
  const clicked = await h.page.evaluate(() => {
    const b = [...document.querySelectorAll('.mate-flow-stale button')].find(x => /^Re-run all/.test(x.textContent));
    b?.click();
    return b?.textContent;
  });
  assert.equal(clicked, 'Re-run all 2');
  await h.page.waitForTimeout(2500);
  assert.equal(await h.page.locator('.mate-flow-stale').count(), 0);
});

test('a data file that changed on disk flags the cell that read it', async () => {
  fs.writeFileSync(path.join(h.proj, 'data.csv'), 'a\nb\nc\n');
  await h.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await h.page.waitForTimeout(1000);
  assert.match(await tagOf('rows = open("data.csv").read().split()\nlen(rows)'), /data\.csv changed on disk/);
});

test('the agent is told which cells are out of date', async () => {
  await h.ask('anything new?');
  const prompt = h.turns().at(-1).prompt;
  assert.match(prompt, /Out of date: these cells ran before something they depend on changed/);
  assert.match(prompt, /read data\.csv, which changed on disk/);
});

test('no page errors', () => {
  assert.deepEqual(h.errors, []);
});
