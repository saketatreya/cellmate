/**
 * Records the README demo: node e2e/demo.mjs [out.gif]
 * The JupyterLab, kernel and cellmate UI are real; the agent's replies come from scenarios/demo.py.
 * Needs ffmpeg.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { REPO, start } from './harness.mjs';

const out = path.resolve(process.argv[2] || path.join(REPO, 'docs', 'demo.gif'));

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
let csv = 'date,rides\n';
for (let i = 0; i < 365; i++) {
  const d = new Date(Date.UTC(2025, 0, 1 + i));
  const weekend = [0, 6].includes(d.getUTCDay());
  const outage = d.getUTCMonth() === 9 && [14, 15, 16].includes(d.getUTCDate());
  const season = 3200 - 1700 * Math.cos((2 * Math.PI * (i - 15)) / 365);
  csv += `${d.toISOString().slice(0, 10)},${outage ? 0 : Math.round(season * (weekend ? 0.74 : 1) * (1 + 0.16 * rnd()))}\n`;
}

const h = await start({ scenario: 'demo.py', notebook: 'rides', files: { 'rides.csv': csv }, viewport: { width: 1000, height: 784 } });
const { page } = h;
try {
  // keep the frame to the notebook: close the file browser if it is open, no toasts
  await page.addStyleTag({ content: '.Toastify { display: none !important; }' });
  if (await page.locator('.jp-FileBrowser:visible').count()) {
    await page.keyboard.press('Control+b');
  }
  await page.waitForTimeout(1500);

  const dir = path.join(h.tmp, 'frames');
  fs.mkdirSync(dir);
  const frames = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(dir, `${String(frames.length).padStart(5, '0')}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ file, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png' });

  const typeAsk = async text => {
    await h.input.click();
    await page.keyboard.type(text, { delay: 38 });
    await page.waitForTimeout(450);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    await h.idle();
  };
  await page.waitForTimeout(500);
  await typeAsk('Plot daily rides from rides.csv. Anything odd?');
  await page.waitForTimeout(2600);

  // a cell of your own
  await page.locator('.jp-Cell').last().click({ position: { x: 90, y: 8 } });
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.keyboard.type('rides = rides[rides["rides"] > 0]', { delay: 45 });
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+Enter');
  await page.waitForTimeout(1100);

  await typeAsk('now compare weekdays and weekends');
  await h.input.click(); // ready for the next question
  await page.waitForTimeout(4000);
  await cdp.send('Page.stopScreencast');
  const end = Date.now() / 1000;

  await h.save();
  for (const c of h.readNb().cells) {
    console.log(`--- ${c.cell_type}\n${[].concat(c.source).join('')}`);
  }
  if (h.readNb().cells.some(c => (c.outputs || []).some(o => o.output_type === 'error') || /SCENARIO ERROR/.test([].concat(c.source).join('')))) {
    throw new Error('a cell failed: not a demo');
  }

  const list = frames
    .map((f, i) => `file '${f.file}'\nduration ${Math.max(0.01, (frames[i + 1]?.t ?? end) - f.t).toFixed(3)}`)
    .join('\n') + `\nfile '${frames.at(-1).file}'\n`;
  fs.writeFileSync(path.join(dir, 'list.txt'), list);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'),
    '-vf', 'crop=iw:ih-24:0:0,fps=10,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
    '-loop', '0', out]);
  console.log(`${frames.length} frames → ${out} (${(fs.statSync(out).size / 1e6).toFixed(2)} MB)`);
} finally {
  await h.stop();
}
