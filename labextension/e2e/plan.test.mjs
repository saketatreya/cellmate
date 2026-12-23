// Plans and predictions: the plan card, Change with feedback, Go, the recorded verdict, /plan, /verify statistics.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { role, srcOf, start } from './harness.mjs';

let h;
before(async () => {
  h = await start({ scenario: 'plan.py', notebook: 'plans' });
});
after(() => h?.stop());

const lastNote = async re => {
  await h.save();
  return h.readNb().cells.map(srcOf).filter(s => re.test(s)).pop() || '';
};

test('the plan card shows steps, estimate and prediction, and waits for Go', async () => {
  await h.send('train a classifier');
  await h.page.waitForSelector('.mate-bar-plan', { timeout: 30000 });
  await h.page.waitForTimeout(300);
  assert.match(await h.liveText(), /Waiting for you to approve the plan/);
  const card = await h.page.locator('.mate-bar-plan').textContent();
  assert.match(card, /proposes a plan: Beat the 0\.85 baseline/);
  assert.match(card, /Fit a logistic regression/);
  assert.match(card, /Estimate\s*under a minute on CPU/);
  assert.match(card, /Prediction\s*Validation accuracy reaches at least 0\.90/);
  await h.shot('plan-card');
});

test('Change sends the feedback to the agent', async () => {
  await h.page.locator('.mate-bar-plan .mate-reason').fill('use three seeds');
  await h.page.locator('.mate-bar-plan button', { hasText: 'Change' }).click();
  await h.idle();
  assert.match(await lastNote(/REVISE/), /wants a different plan: use three seeds/);
});

test('Go runs the plan, and the verdict is recorded on the request', async () => {
  await h.send('train a classifier');
  await h.page.waitForSelector('.mate-bar-plan', { timeout: 30000 });
  await h.page.keyboard.press('Alt+Enter');
  await h.idle();
  const line = h.page.locator('.jp-Cell.mate-request').last().locator('.mate-plan-line');
  assert.match(await line.textContent(), /Plan · 3 steps.*Predicts: Validation accuracy reaches at least 0\.90.*Prediction held/);
  await line.click();
  assert.match(await h.page.locator('.jp-Cell.mate-request').last().locator('.mate-plan .mate-plan-body').textContent(), /Prediction held\s*Validation accuracy is 0\.91/);
  await h.shot('plan-resolved');
  await h.save();
  const req = h.readNb().cells.filter(c => role(c) === 'prompt').pop();
  assert.equal(req.metadata.cellmate.plan.verdict.outcome, 'held');
  assert.equal(req.metadata.cellmate.plan.steps.length, 3);
});

test('the Drawer lists the outcome next to the turn', async () => {
  await h.drawerTab('Notebook');
  assert.match(await h.page.locator('.mate-outline-turn').last().textContent(), /Prediction held/);
  await h.page.keyboard.press('Control+Shift+L');
});

test('resolving without a plan is refused', async () => {
  await h.ask('resolve without a plan');
  assert.match(await lastNote(/RESULT:/), /no approved plan in this turn/);
});

test('/plan asks for a plan first on that request only', async () => {
  await h.ask('/plan look at the data');
  assert.match(h.turns().at(-1).prompt, /Plan first:/);
  await h.ask('look again');
  assert.doesNotMatch(h.turns().at(-1).prompt, /Plan first:/);
});

test('Verify asks for the statistical checks', async () => {
  const n = h.turns().length;
  assert.ok(await h.requestButton(1, 'Verify'), 'the turn that ran cells offers Verify');
  await h.waitTurns(n);
  assert.match(h.turns().at(-1).prompt, /Test-set reuse: was the test set used for model selection/);
});

test('the Markdown report includes the plan and its outcome', async () => {
  await h.send('/export md');
  await h.page.waitForTimeout(2500);
  const report = fs.readFileSync(path.join(h.proj, 'plans-report.md'), 'utf8');
  assert.match(report, /\*\*Plan\*\*: Beat the 0\.85 baseline/);
  assert.match(report, /\*Prediction held:\* Validation accuracy is 0\.91/);
});

test('no page errors', () => {
  assert.deepEqual(h.errors, []);
});
