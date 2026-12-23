// What a turn waits for: specific statuses, Show, revealing hidden approval bars, Retry resets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { start } from './harness.mjs';

let h;
before(async () => {
  h = await start({ scenario: 'waiting.py', notebook: 'waits' });
});
after(() => h?.stop());

const showVisible = () =>
  h.page.evaluate(() => {
    const b = document.querySelector('.mate-ask-end .mate-live-action');
    return !!b && !b.hidden && b.textContent === 'Show';
  });

test('a risky new cell waits for an OK to run, with Show', async () => {
  await h.send('check env');
  await h.page.waitForSelector('.mate-bar-wait', { timeout: 30000 });
  await h.page.waitForTimeout(300);
  const t = await h.liveText();
  assert.match(t, /Waiting for your OK to run a cell/);
  assert.doesNotMatch(t, /answer/);
  assert.ok(await showVisible());
  assert.equal(await h.page.locator('.jp-Cell.mate-request .mate-meta button', { hasText: 'Show' }).count(), 1);
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
  assert.ok(!(await showVisible()));
  assert.equal(await h.page.locator('.mate-meta button', { hasText: 'Show' }).count(), 0);
});

test('a question waits for an answer', async () => {
  await h.send('which metric?');
  await h.page.waitForSelector('.mate-bar-question', { timeout: 30000 });
  await h.page.waitForTimeout(300);
  assert.match(await h.liveText(), /Waiting for your answer/);
  await h.page.keyboard.press('Escape');
  await h.page.keyboard.press('1');
  await h.idle();
});

test('a risky helper cell is unfolded while it waits', async () => {
  await h.send('add a helper');
  await h.page.waitForSelector('.mate-bar-wait', { timeout: 30000 });
  await h.page.waitForTimeout(400);
  const s = await h.page.evaluate(() => {
    const cell = document.querySelector('.mate-bar-wait')?.closest('.jp-Cell');
    const ia = cell?.querySelector('.jp-InputArea');
    return { folded: cell?.classList.contains('mate-helper-folded'), shown: !!ia && ia.getBoundingClientRect().height > 0 };
  });
  assert.deepEqual(s, { folded: false, shown: true });
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
});

test('Retry starts a fresh conversation that is told about the rewind', async () => {
  for (let i = 1; i <= 6; i++) {
    await h.ask(`plot ${i}`);
  }
  const was = h.turns().at(-1);
  const n = h.turns().length;
  assert.ok(await h.requestButton(-1, 'Retry'));
  await h.waitTurns(n);
  const now = h.turns().at(-1);
  assert.equal(now.turn, was.turn);
  assert.notEqual(now.pid, was.pid);
  assert.match(now.prompt, /rewound the notebook/);
  assert.doesNotMatch(was.prompt, /rewound the notebook/);
  await h.closeToasts();
});

test('an approval inside a collapsed turn is revealed and findable with Show', async () => {
  assert.ok(await h.requestButton(0, 'Collapse'));
  await h.page.waitForTimeout(400);
  assert.ok(
    await h.page.evaluate(() => [...document.querySelectorAll('.jp-Cell')].some(c => c.classList.contains('mate-folded-cell') && c.textContent.includes('env ok')))
  );
  await h.send('/clean');
  await h.page.waitForSelector('.mate-bar-review', { timeout: 30000 });
  await h.page.waitForTimeout(1200);
  assert.match(await h.liveText(), /Waiting for your OK on a change/);
  assert.ok(
    await h.page.evaluate(() => {
      const cell = document.querySelector('.mate-bar-review')?.closest('.jp-Cell');
      return !!cell && !cell.classList.contains('mate-folded-cell') && getComputedStyle(cell).display !== 'none';
    }),
    'collapsed turn expanded'
  );
  assert.ok(await h.inView('.mate-bar-review'), 'scrolled into view');
  await h.page.evaluate(() => document.querySelector('.mate-ask-end').scrollIntoView({ block: 'end' }));
  await h.page.waitForTimeout(1500);
  assert.ok(!(await h.inView('.mate-bar-review')), 'out of view after scrolling away');
  assert.ok(await showVisible());
  await h.page.locator('.mate-ask-end .mate-live-action').click();
  await h.page.waitForTimeout(1500);
  assert.ok(await h.inView('.mate-bar-review'), 'Show brings it back');
  await h.page.keyboard.press('Alt+Enter');
  await h.waitToast('Cleaned up');
});
