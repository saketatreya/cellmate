/**
 * Browser end-to-end harness: an isolated project, a real cellmate server started by `cm`,
 * a scripted fake `claude` (e2e/fakes/claude), and headless Chromium driving JupyterLab.
 *
 * Each test file calls `start()` once. Nothing touches your real state: XDG dirs, Jupyter
 * config/settings/workspaces and the project live in a temporary directory.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
const PY = process.env.CELLMATE_PYTHON || path.join(REPO, '.venv', 'bin', 'python');
const FAKES = path.join(HERE, 'fakes');

/** A minimal valid PDF with one line of Helvetica text per page. */
export function makePdf(pages, title = '') {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null];
  const kids = [];
  const font = 3 + 2 * pages.length;
  pages.forEach((text, i) => {
    const pageNo = 3 + 2 * i;
    kids.push(`${pageNo} 0 R`);
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${pageNo + 1} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const infoNo = objs.length + 1;
  objs.push(`<< /Title (${title}) >>`);
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, n) => {
    offsets.push(out.length);
    out += `${n + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoNo} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export const srcOf = c => (Array.isArray(c.source) ? c.source.join('') : c.source);
export const role = c => c.metadata?.cellmate?.role;

export async function start({ scenario, notebook = 'e2e', files = {}, env: extraEnv = {}, viewport = { width: 1300, height: 850 } } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cellmate-e2e-'));
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  // the kernel uses the repo's venv (numpy, pandas, matplotlib, ipykernel) instead of a new one
  fs.symlinkSync(path.dirname(path.dirname(PY)), path.join(proj, '.venv'));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
    fs.writeFileSync(path.join(proj, rel), body);
  }
  const log = path.join(tmp, 'agent-log.jsonl');
  // only the scripted claude: drop PATH entries that hold a real `agy` (or `claude`)
  const pathDirs = (process.env.PATH || '')
    .split(path.delimiter)
    .filter(d => d && !['agy', 'claude'].some(x => fs.existsSync(path.join(d, x))));
  const env = {
    ...process.env,
    PATH: [FAKES, ...pathDirs].join(path.delimiter),
    XDG_DATA_HOME: path.join(tmp, 'data'),
    XDG_STATE_HOME: path.join(tmp, 'state'),
    JUPYTER_CONFIG_DIR: path.join(tmp, 'jupyter-config'),
    JUPYTERLAB_SETTINGS_DIR: path.join(tmp, 'lab-settings'),
    JUPYTERLAB_WORKSPACES_DIR: path.join(tmp, 'workspaces'),
    CELLMATE_E2E_LOG: log,
    CELLMATE_E2E_SCENARIO: scenario ? path.join(HERE, 'scenarios', scenario) : '',
    ...extraEnv
  };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) {
      delete env[k];
    }
  }
  const cm = args => execFileSync(PY, ['-m', 'cellmate.cli', ...args], { cwd: proj, env, encoding: 'utf8' });
  const out = cm([notebook, '--no-open']);
  const url = /http:\/\/127\.0\.0\.1:\d+\/lab\?token=[0-9a-f]+/.exec(out)?.[0];
  if (!url) {
    throw new Error(`cm printed no URL:\n${out}`);
  }
  const [origin, query] = url.split('/lab?');
  const nbFile = notebook.endsWith('.ipynb') ? notebook : `${notebook}.ipynb`;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${origin}/lab/tree/${nbFile}?${query}`, { waitUntil: 'domcontentloaded' });
  const input = page.locator('.mate-ask-end .mate-ask-input:visible').first();
  await input.waitFor({ state: 'visible', timeout: 60000 });
  await page.waitForTimeout(1500);
  // collapse the file browser so the notebook has room
  await page.evaluate(() =>
    document.querySelector('.jp-SideBar .lm-TabBar-tab.lm-mod-current')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  );

  const h = {
    tmp,
    proj,
    page,
    input,
    errors,
    origin,
    query,
    nbFile,
    cm,
    /** Type into the ask line at the end of the notebook and press Enter. */
    async send(text) {
      await input.click();
      await input.fill(text);
      await page.keyboard.press('Enter');
    },
    /** Wait until no turn is working or waiting. */
    async idle(timeout = 60000) {
      await page.waitForTimeout(300);
      await page.waitForFunction(
        () => !document.querySelector('.jp-Cell.mate-state-working, .jp-Cell.mate-state-waiting, .jp-Cell.mate-state-stopping'),
        null,
        { timeout }
      );
      await page.waitForTimeout(300);
    },
    /** Send a request and wait for it to finish. */
    async ask(text, timeout) {
      const before = await page.locator('.jp-Cell.mate-request').count();
      await h.send(text);
      await page.waitForFunction(n => document.querySelectorAll('.jp-Cell.mate-request').length > n, before, { timeout: 20000 }).catch(() => {});
      await h.idle(timeout);
    },
    liveText: () => page.evaluate(() => document.querySelector('.mate-ask-end .mate-ask-working')?.textContent || ''),
    async waitToast(re, timeout = 60000) {
      await page.waitForFunction(
        src => [...document.querySelectorAll('.Toastify__toast')].some(t => new RegExp(src).test(t.textContent)),
        re,
        { timeout }
      );
      return page.evaluate(
        src => [...document.querySelectorAll('.Toastify__toast')].find(t => new RegExp(src).test(t.textContent)).textContent,
        re
      );
    },
    closeToasts: () => page.evaluate(() => document.querySelectorAll('.Toastify__close-button').forEach(b => b.click())),
    /** Save the notebook (Ctrl+S from command mode) and read it from disk. */
    async save() {
      await page.locator('.jp-Notebook').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(1200);
    },
    readNb: (file = nbFile) => JSON.parse(fs.readFileSync(path.join(proj, file), 'utf8')),
    /** Everything the fake agent logged, in order: turns ({turn, pid, prompt}) and tool calls ({tool, args, result}). */
    log() {
      if (!fs.existsSync(log)) {
        return [];
      }
      return fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l));
    },
    /** Tool calls made since the last turn whose prompt matches `re`. */
    callsSince(re) {
      const all = h.log();
      let i = -1;
      all.forEach((e, k) => {
        if (e.turn !== undefined && re.test(e.prompt)) {
          i = k;
        }
      });
      return all.slice(i + 1).filter(e => e.tool !== undefined);
    },
    /** Turns the fake agent saw: [{turn, pid, prompt, ...}] */
    turns() {
      if (!fs.existsSync(log)) {
        return [];
      }
      return fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
        .filter(e => e.turn !== undefined);
    },
    /** Tool calls the fake agent made: [{tool, error, result}] */
    toolCalls() {
      if (!fs.existsSync(log)) {
        return [];
      }
      return fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
        .filter(e => e.tool !== undefined);
    },
    /** Click a button in the footer of the Nth request (negative: from the end). */
    async requestButton(n, label) {
      return page.evaluate(
        ({ n, label }) => {
          const reqs = [...document.querySelectorAll('.jp-Cell.mate-request')];
          const r = reqs.at(n);
          const b = r && [...r.querySelectorAll('.mate-meta button')].find(x => x.textContent.startsWith(label));
          if (!b) {
            return false;
          }
          b.click();
          return true;
        },
        { n, label }
      );
    },
    /** Wait until the fake agent has seen more than `n` turns, then until the notebook is idle. */
    async waitTurns(n, timeout = 30000) {
      const t0 = Date.now();
      while (h.turns().length <= n) {
        if (Date.now() - t0 > timeout) {
          throw new Error(`no new turn after ${timeout} ms`);
        }
        await page.waitForTimeout(200);
      }
      await h.idle();
    },
    async openDrawer() {
      const open = await page.evaluate(() => !!document.querySelector('#cellmate-research-drawer:not(.lm-mod-hidden)'));
      if (!open) {
        await page.keyboard.press('Control+Shift+L');
        await page.waitForSelector('#cellmate-research-drawer:not(.lm-mod-hidden)', { timeout: 5000 });
      }
    },
    async drawerTab(name) {
      await h.openDrawer();
      await page.locator('.mate-drawer-tab', { hasText: name }).click();
      await page.waitForTimeout(300);
    },
    /** Is the element matching `sel` visible inside the notebook's scroll area? */
    inView: sel =>
      page.evaluate(s => {
        const e = document.querySelector(s);
        if (!e || !e.isConnected) {
          return false;
        }
        const r = e.getBoundingClientRect();
        const nb = document.querySelector('.jp-NotebookPanel:not(.lm-mod-hidden) .jp-WindowedPanel-outer')?.getBoundingClientRect();
        return r.height > 0 && !!nb && r.bottom > nb.top + 4 && r.top < nb.bottom - 4;
      }, sel),
    shot: name => page.screenshot({ path: path.join(process.env.CELLMATE_E2E_SHOTS || tmp, `${name}.png`) }),
    async stop() {
      await browser.close().catch(() => {});
      try {
        cm(['--stop']);
      } catch {
        // already stopped
      }
      if (!process.env.CELLMATE_E2E_KEEP) {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  };
  return h;
}
