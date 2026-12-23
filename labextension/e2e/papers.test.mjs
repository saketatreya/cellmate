// Papers as sources: drop a PDF, mention a page, fetch from arXiv, list in the Drawer, cite in reports.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { makePdf, srcOf, start } from './harness.mjs';

const canExtract = (() => {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

let h;
let arxiv;
before(async () => {
  arxiv = http.createServer((req, res) => {
    if (req.url.startsWith('/pdf/1706.03762')) {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      res.end(makePdf(['Attention Is All You Need']));
    } else if (req.url.startsWith('/api')) {
      res.writeHead(200, { 'Content-Type': 'application/atom+xml' });
      res.end(
        '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Attention Is All You Need</title>' +
          '<published>2017-06-12T00:00:00Z</published><author><name>Ashish Vaswani</name></author></entry></feed>'
      );
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(r => arxiv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${arxiv.address().port}`;
  h = await start({
    scenario: 'papers.py',
    notebook: 'reading',
    env: { CELLMATE_ARXIV_URL: base, CELLMATE_ARXIV_API: `${base}/api` }
  });
});
after(async () => {
  await h?.stop();
  arxiv?.close();
});

const lastNote = async re => {
  await h.save();
  return h.readNb().cells.map(srcOf).filter(s => re.test(s)).pop() || '';
};

test('dropping a PDF on the ask line stores it under papers/ and mentions it', async () => {
  const b64 = makePdf(['Introduction to attention', 'Equation one softmax'], 'Attention').toString('base64');
  await h.page.evaluate(data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'Attention.pdf', { type: 'application/pdf' }));
    document.querySelector('.mate-ask-end').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, b64);
  await h.page.waitForFunction(() => /@papers\/attention\.pdf/.test(document.querySelector('.mate-ask-end .mate-ask-input').value), null, {
    timeout: 15000
  });
  assert.ok(fs.existsSync(path.join(h.proj, 'papers', 'attention.pdf')));
  await h.closeToasts();
});

test('mentioning a page puts that page in the context', async () => {
  await h.input.fill('');
  await h.ask('what does @papers/attention.pdf#p2 compute?');
  const prompt = h.turns().at(-1).prompt;
  assert.match(prompt, /<paper path="papers\/attention\.pdf" title="Attention"/);
  assert.match(prompt, /The researcher points at page 2\./);
  if (canExtract) {
    assert.match(prompt, /Equation one softmax/);
    assert.doesNotMatch(prompt, /Introduction to attention/);
  }
});

test('/paper with an arXiv id fetches the PDF and mentions it', async () => {
  await h.ask('/paper 1706.03762 eq. 1');
  const prompt = h.turns().at(-1).prompt;
  assert.match(prompt, /Reproduce from paper specification: eq\. 1 @papers\/1706\.03762-attention-is-all-you-need\.pdf/);
  assert.match(prompt, /<paper path="papers\/1706\.03762-attention-is-all-you-need\.pdf" title="Attention Is All You Need" by="Ashish Vaswani, 2017"/);
  assert.ok(fs.existsSync(path.join(h.proj, 'papers', '1706.03762-attention-is-all-you-need.pdf')));
  await h.closeToasts();
});

test('the Drawer lists papers, and Mention adds one to the ask line', async () => {
  await h.drawerTab('Project');
  const rows = h.page.locator('.mate-paper');
  assert.equal(await rows.count(), 2);
  assert.match(await rows.first().textContent(), /Attention Is All You Need.*Ashish Vaswani · 2017/);
  await rows.first().locator('button', { hasText: 'Mention' }).click();
  assert.match(await h.input.inputValue(), /@papers\/1706\.03762-attention-is-all-you-need\.pdf $/);
  await h.input.fill('');
  await h.shot('papers-drawer');
  await h.page.keyboard.press('Control+Shift+L');
});

test('the report lists the papers the notebook cites', async () => {
  assert.match(await lastNote(/Per \[Attention/), /papers\/attention\.pdf#page=2/);
  await h.send('/export md');
  await h.page.waitForTimeout(2500);
  const report = fs.readFileSync(path.join(h.proj, 'reading-report.md'), 'utf8');
  assert.match(report, /## References\n\n1\. \*Attention\*\. \[papers\/attention\.pdf\]/);
  assert.match(report, /Ashish Vaswani\. \*Attention Is All You Need\*\. 2017\. \[https:\/\/arxiv\.org\/abs\/1706\.03762\]/);
});

test('no page errors', () => {
  assert.deepEqual(h.errors, []);
});
