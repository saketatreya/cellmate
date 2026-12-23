// Core turn mechanics: runs, edits of your cells (accept/reject with a reason), delete approval,
// Undo, peek, .py module review, checkpoints, rewind, pins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { role, srcOf, start } from './harness.mjs';

let h;
before(async () => {
  h = await start({ scenario: 'core.py', notebook: 'core', files: { 'utils.py': 'def double(v):\n    return 2 * v\n' } });
});
after(() => h?.stop());

const sources = async () => {
  await h.save();
  return h.readNb().cells.map(srcOf);
};
const lastNote = async re => (await sources()).filter(s => re.test(s)).pop() || '';

test('a turn adds a request, a code cell and a note', async () => {
  await h.ask('make x');
  const nb = (await h.save(), h.readNb());
  assert.equal(nb.cells.filter(c => role(c) === 'prompt').length, 1);
  const code = nb.cells.find(c => srcOf(c).startsWith('x = 41'));
  assert.ok(code, 'code cell');
  assert.equal(srcOf({ source: code.outputs[0].data['text/plain'] }), '41');
  assert.ok(nb.cells.some(c => srcOf(c).includes('Made **x**')), 'note cell');
});

test('the researcher adds and runs a cell of their own', async () => {
  // select the last cell, insert one below it, type and run
  await h.page.locator('.jp-Cell').last().click({ position: { x: 60, y: 8 } });
  await h.page.keyboard.press('Escape');
  await h.page.keyboard.press('b');
  await h.page.keyboard.press('Enter');
  await h.page.keyboard.type('y = x + 1\ny');
  await h.page.keyboard.press('Shift+Enter');
  await h.page.waitForTimeout(1500);
  assert.ok((await sources()).includes('y = x + 1\ny'));
});

test('an edit of your cell waits for review; Reject sends the reason to the agent', async () => {
  await h.send('edit my cell');
  await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
  assert.match(await h.liveText(), /Waiting for you to review a change/);
  // the change shows as a diff inside the cell's own editor
  assert.ok(await h.page.evaluate(() => !!document.querySelector('.mate-bar-review')?.closest('.jp-Cell')?.querySelector('.cm-deletedChunk, .cm-changedLine, .mate-diff')));
  await h.page.locator('.mate-bar-review .mate-reason').fill('keep the +1');
  await h.page.keyboard.press('Enter');
  await h.idle();
  assert.match(await lastNote(/EDIT RESULT/), /keep the \+1/);
  assert.ok((await sources()).includes('y = x + 1\ny'), 'cell unchanged');
});

test('accepting the edit changes and re-runs your cell', async () => {
  await h.send('edit my cell');
  await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
  await h.save();
  const cell = h.readNb().cells.find(c => srcOf(c) === 'y = x + 2\ny');
  assert.ok(cell, 'edited');
  assert.equal(srcOf({ source: cell.outputs[0].data['text/plain'] }), '43');
});

test('deleting a cell from an earlier turn asks first; Undo brings it back', async () => {
  await h.send('delete the x cell');
  await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
  assert.match(await h.liveText(), /Waiting for your OK to delete a cell/);
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
  assert.ok(!(await sources()).some(s => s.startsWith('x = 41')), 'deleted');
  assert.ok(await h.requestButton(-1, 'Undo'));
  await h.page.waitForTimeout(800);
  const srcs = await sources();
  assert.ok(srcs.some(s => s.startsWith('x = 41')), 'restored by Undo');
  await h.save();
  const req = h.readNb().cells.find(c => srcOf(c) === 'delete the x cell');
  assert.equal(req.metadata.cellmate.status, 'undone', 'the request stays, marked undone');
  await h.closeToasts();
});

test('peek reads the live kernel without adding cells', async () => {
  const before = (await sources()).length;
  await h.ask('peek at x');
  const call = h.toolCalls().filter(c => c.tool === 'peek').pop();
  assert.match(call.result, /82/);
  assert.ok(!call.error);
  // only the request and its note were added
  assert.equal((await sources()).length, before + 2);
});

test('the agent writes a new module without asking', async () => {
  await h.ask('write a module');
  assert.match(fs.readFileSync(path.join(h.proj, 'helpers.py'), 'utf8'), /return 2 \* v/);
});

test('an edit to an existing project .py file waits for review', async () => {
  const file = path.join(h.proj, 'utils.py');
  await h.send('edit the module');
  await h.page.waitForSelector('.mate-mod-review', { timeout: 30000 });
  assert.match(await h.liveText(), /Waiting for you to review utils\.py/);
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
  assert.match(fs.readFileSync(file, 'utf8'), /return v \+ v/);
});

test('a checkpoint restores the notebook to before later turns', async () => {
  await h.send('/checkpoint before plots');
  await h.page.waitForTimeout(1200);
  await h.closeToasts();
  await h.ask('plot 3');
  assert.ok((await sources()).some(s => s.includes('i * 3')));
  await h.drawerTab('Notebook');
  const row = h.page.locator('.mate-ckpt-card', { hasText: 'before plots' });
  assert.equal(await row.count(), 1);
  await row.locator('button', { hasText: 'Restore' }).click();
  await h.page.waitForTimeout(500);
  const ok = h.page.locator('.jp-Dialog button.jp-mod-accept');
  if (await ok.count()) {
    await ok.click();
  }
  await h.page.waitForTimeout(1500);
  assert.ok(!(await sources()).some(s => s.includes('i * 3')), 'plot turn gone');
  await h.page.keyboard.press('Control+Shift+Y');
  await h.closeToasts();
});

test('Rewind here removes later turns and tells the agent', async () => {
  await h.ask('step 1');
  await h.ask('step 2');
  const reqs = await h.page.locator('.jp-Cell.mate-request').count();
  assert.ok(await h.requestButton(-2, 'Rewind here'));
  await h.page.waitForTimeout(500);
  const ok = h.page.locator('.jp-Dialog button.jp-mod-accept');
  if (await ok.count()) {
    await ok.click();
  }
  await h.page.waitForTimeout(1000);
  assert.equal(await h.page.locator('.jp-Cell.mate-request').count(), reqs - 1);
  assert.ok(!(await sources()).some(s => s.includes('step_2 = 2')));
  await h.closeToasts();
  await h.ask('step 3');
  assert.match(await lastNote(/Step 3 done/), /REWOUND=True/);
});

test('a plot can be pinned to the Research Drawer', async () => {
  await h.ask('plot 5');
  const clicked = await h.page.evaluate(() => {
    const cell = [...document.querySelectorAll('.jp-CodeCell')].find(c => c.textContent.includes('i * 5'));
    const b = cell && [...cell.querySelectorAll('button')].find(x => x.textContent === 'Pin');
    b?.click();
    return !!b;
  });
  assert.ok(clicked, 'Pin button');
  await h.page.waitForTimeout(500);
  await h.drawerTab('Inspect');
  assert.ok((await h.page.locator('#cellmate-research-drawer img').count()) >= 1);
  await h.page.keyboard.press('Control+Shift+Y');
});

test('Undo restores several deleted cells in their order, with their ids', async () => {
  await h.ask('make abc');
  await h.save();
  const ids = Object.fromEntries(
    h.readNb().cells.filter(c => /^[abc]_val = /.test(srcOf(c))).map(c => [srcOf(c)[0], c.id])
  );
  await h.send('delete b and c');
  for (let i = 0; i < 2; i++) {
    await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
    await h.page.keyboard.press('Alt+Enter');
    await h.page.waitForTimeout(300);
  }
  await h.idle();
  assert.ok(!(await sources()).some(s => /^[bc]_val/.test(s)), 'deleted');
  assert.ok(await h.requestButton(-1, 'Undo'));
  await h.page.waitForTimeout(800);
  await h.save();
  const cells = h.readNb().cells.filter(c => /^[abc]_val = /.test(srcOf(c)));
  assert.deepEqual(cells.map(c => srcOf(c)[0]), ['a', 'b', 'c'], 'original order');
  assert.deepEqual(cells.map(c => c.id), [ids.a, ids.b, ids.c], 'same cell ids');
  await h.closeToasts();
});

test('Alt+Enter in another cell never approves a pending change', async () => {
  await h.send('delete the x cell');
  await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
  // edit-mode focus in a different cell, as when running your own code
  const other = h.page.locator('.jp-CodeCell', { hasText: 'a_val = 1' }).locator('.cm-content');
  await other.click();
  await h.page.keyboard.press('Alt+Enter');
  await h.page.waitForTimeout(600);
  assert.equal(await h.page.locator('.mate-bar-review').count(), 1, 'still waiting');
  await h.page.locator('.mate-bar-review button', { hasText: 'Keep' }).click();
  await h.idle();
  await h.closeToasts();
});

test('no page errors', () => {
  assert.deepEqual(h.errors, []);
});

test('shortcuts: ask line, Drawer and Chat, without taking over the JupyterLab launcher', async () => {
  const { page } = h;
  const shown = id => page.evaluate(i => !!document.querySelector(`#${i}:not(.lm-mod-hidden)`), id);
  await h.save(); // focus the notebook, in command mode
  await page.keyboard.press('Control+Shift+Enter');
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.mate-ask-end')), 'ask line focused');
  // from inside the ask line, which suppresses JupyterLab's shortcuts
  const drawer = await shown('cellmate-research-drawer');
  await page.keyboard.press('Control+Shift+Y');
  await page.waitForTimeout(400);
  assert.equal(await shown('cellmate-research-drawer'), !drawer, 'Drawer toggled');
  const chat = await page.locator('.mate-chat-panel:visible, .mate-chat:visible').count();
  await page.locator('.mate-ask-end .mate-ask-input:visible').first().click();
  await page.keyboard.press('Control+Shift+O');
  await page.waitForTimeout(600);
  assert.notEqual(await page.locator('.mate-chat-panel:visible, .mate-chat:visible').count(), chat, 'Chat toggled');
  await h.save();
  await page.keyboard.press('Control+Shift+L');
  await page.waitForSelector('.jp-Launcher', { state: 'visible', timeout: 5000 });
});
