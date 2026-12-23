import assert from 'node:assert/strict';
import test from 'node:test';

import { agentLabel, agentOf, effortsOf, modelName, modelOf, usableAgent } from '../lib/catalog.js';
import { visualPins } from '../lib/comparator.js';
import { lineDiff } from '../lib/diff.js';
import { buildInspectVarCode, parseInspectOutput } from '../lib/inspector.js';
import {
  activeMentionQuery,
  activeSlashQuery,
  extractCellReferences,
  filterMentions,
  parseSlashSubmission,
  slashCandidates
} from '../lib/mentions.js';
import { formatQuotedSelection } from '../lib/selection.js';
import {
  KEY,
  companionModuleFor,
  extractPythonSignatures,
  formatDuration,
  formatTelemetryPill,
  meta,
  outputsText,
  parseVarsOutput,
  plainCellMeta,
  setMeta,
  slugify
} from '../lib/util.js';

const AGENTS = [
  {
    id: 'claude',
    label: 'Claude',
    available: true,
    models: [
      { id: 'default', label: 'Default (Opus 5.5)', description: '', efforts: ['low', 'medium', 'high'], more: false, resolved: 'claude-opus-5-5' },
      { id: 'sonnet', label: 'Sonnet 5.5', description: 'Fast', efforts: ['low', 'medium'], more: false, resolved: 'claude-sonnet-5-5' }
    ],
    default: { model: 'default', effort: '' },
    effort_label: 'Effort'
  },
  {
    id: 'agy',
    label: 'Antigravity',
    available: true,
    models: [
      { id: 'gemini-4-neon', label: 'Gemini Neon', description: '', efforts: ['low', 'high'], more: false },
      { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', description: '', efforts: [], more: false }
    ],
    default: { model: 'gemini-4-neon', effort: 'high' },
    effort_label: 'Thinking'
  }
];

test('catalog helpers resolve defaults, short names, and no-effort models', () => {
  assert.equal(agentOf(AGENTS, 'claude')?.label, 'Claude');
  assert.equal(agentLabel([], 'agy'), 'Antigravity');
  assert.equal(modelName(AGENTS, { agent: 'claude', model: '', effort: '' }), 'Opus 5.5');
  assert.equal(modelName(AGENTS, { agent: 'claude', model: 'sonnet', effort: 'low' }), 'Sonnet 5.5');
  assert.equal(modelName(AGENTS, { agent: 'claude', model: 'custom-id', effort: '' }), 'custom-id');
  assert.deepEqual(effortsOf(AGENTS, { agent: 'agy', model: 'gemini-pro-orchestrator-neon', effort: '' }), []);
  assert.equal(modelOf(AGENTS, { agent: 'agy', model: '', effort: '' })?.id, 'gemini-4-neon');
});

test('lineDiff computes minimal unified operations and handles large inputs', () => {
  const d = lineDiff('a = 1\nb = 2\nc = 3', 'a = 1\nb = 20\nc = 3\nd = 4');
  assert.deepEqual(d, [
    { op: ' ', text: 'a = 1' },
    { op: '-', text: 'b = 2' },
    { op: '+', text: 'b = 20' },
    { op: ' ', text: 'c = 3' },
    { op: '+', text: 'd = 4' }
  ]);
  const big = Array.from({ length: 600 }, (_, i) => `line ${i}`).join('\n');
  const fallback = lineDiff(big, big + '\nextra');
  assert.equal(fallback[0].op, '-');
  assert.equal(fallback[fallback.length - 1].op, '+');
});

test('slugify, outputsText, and cell metadata helpers', () => {
  assert.equal(slugify('Load data/sales_2025.csv and plot revenue by region'), 'sales-2025-revenue-region');
  assert.equal(slugify('please fix the error in this cell'), '');

  const out = outputsText([
    { output_type: 'stream', name: 'stdout', text: ['hello ', 'world'] },
    { output_type: 'display_data', data: { 'image/png': 'abc' } },
    { output_type: 'execute_result', data: { 'text/plain': '42' } },
    { output_type: 'error', ename: 'KeyError', evalue: "'x'" }
  ]);
  assert.equal(out, "hello world\n[figure]\n42\nKeyError: 'x'");
  assert.ok(outputsText([{ output_type: 'stream', text: 'a'.repeat(4000) }]).endsWith('…'));

  const store = new Map();
  const fakeCell = {
    model: {
      getMetadata: k => store.get(k),
      setMetadata: (k, v) => store.set(k, v)
    }
  };
  setMeta(fakeCell, { role: 'prompt', agent: 'claude', error: 'bad' });
  assert.deepEqual(meta(fakeCell), { role: 'prompt', agent: 'claude', error: 'bad' });
  setMeta(fakeCell, { error: undefined, status: 'ok' });
  assert.deepEqual(store.get(KEY), { role: 'prompt', agent: 'claude', status: 'ok' });
});

test('parseVarsOutput extracts GPU memory and structured ML variables', () => {
  const raw = [
    '__GPU__: NVIDIA H100 — 14.2 / 80.0 GB allocated (cuda:0)',
    '- model: Transformer (124.40M params, cuda:0, train)',
    '- logits: Tensor shape=(32, 50257) dtype=torch.float16 device=cuda:0 [HAS NaN!]',
    '- train_df: DataFrame shape=(50000, 8) columns=[\'id\', \'text\']'
  ].join('\n');
  const parsed = parseVarsOutput(raw);
  assert.equal(parsed.gpu, 'NVIDIA H100 — 14.2 / 80.0 GB allocated (cuda:0)');
  assert.equal(parsed.vars.length, 3);
  assert.equal(parsed.vars[0].name, 'model');
  assert.ok(parsed.vars[1].detail.includes('[HAS NaN!]'));
  assert.ok(!parsed.summary.includes('__GPU__:'));
});

test('@-mention query detection, candidate ranking, and cell reference extraction', () => {
  assert.deepEqual(activeMentionQuery('Compare @tra with baseline', 12), {
    mode: 'mention',
    start: 8,
    end: 12,
    query: 'tra'
  });
  assert.equal(activeMentionQuery('email user@example.com', 22), null);

  assert.deepEqual(activeSlashQuery('/ver', 4), { mode: 'slash', start: 0, end: 4, query: 'ver' });
  assert.equal(activeSlashQuery('path/to/file', 12), null);
  assert.deepEqual(parseSlashSubmission('/ablate weight_decay=0.05'), { cmd: 'ablate', rest: 'weight_decay=0.05' });
  assert.deepEqual(parseSlashSubmission('/chat why is grad norm spiking?'), {
    cmd: 'chat',
    rest: 'why is grad norm spiking?'
  });
  assert.deepEqual(parseSlashSubmission('/chat'), { cmd: 'chat', rest: '' });
  assert.equal(parseSlashSubmission('/unknown foo'), null);
  assert.equal(filterMentions(slashCandidates(), 'cl')[0].token, 'clean');
  assert.equal(filterMentions(slashCandidates(), 'ch')[0].token, 'chat');

  const cands = [
    { kind: 'var', token: 'train_loss', label: 'train_loss', detail: 'Tensor shape=(100,)' },
    { kind: 'file', token: 'src/trainer.py', label: 'src/trainer.py', detail: 'project file' },
    { kind: 'notebook', token: '2026-12-20-baseline.ipynb', label: '2026-12-20-baseline.ipynb', detail: 'prior notebook' },
    { kind: 'cell', token: '[4]', label: 'cell [4]', detail: 'fig, ax = plt.subplots()' }
  ];
  const ranked = filterMentions(cands, 'tra');
  assert.equal(ranked[0].token, 'train_loss');
  assert.equal(ranked[1].token, 'src/trainer.py');

  const refs = extractCellReferences('Check @[4] against @[12] and @cell[deadbeef]');
  assert.deepEqual(refs.numbers, [4, 12]);
  assert.deepEqual(refs.ids, ['deadbeef']);
});

test('UX pass v2 helpers: /checkpoint slash, telemetry formatting, selection quotes, var inspect & visual pins', () => {
  assert.deepEqual(parseSlashSubmission('/checkpoint before RoPE swap'), {
    cmd: 'checkpoint',
    rest: 'before RoPE swap'
  });
  assert.equal(filterMentions(slashCandidates(), 'check')[0].token, 'checkpoint');

  assert.equal(formatDuration(48), '48 ms');
  assert.equal(formatDuration(2430), '2.43 s');
  assert.equal(formatDuration(125000), '2m 5s');
  assert.equal(
    formatTelemetryPill({ duration_ms: 3400, peak_vram_gb: 14.2, delta_vram_gb: 1.6 }),
    '3.40 s · peak 14.2 GB (+1.6 GB VRAM)'
  );
  assert.equal(formatTelemetryPill({ duration_ms: 85 }), '85 ms');

  assert.equal(formatQuotedSelection('line 1\nline 2'), '> line 1\n> line 2');

  const code = buildInspectVarCode('logits');
  assert.ok(code.includes('"logits"') && code.includes('__CC_INSPECT__:'));
  const parsed = parseInspectOutput(
    'noise\n__CC_INSPECT__:{"name":"logits","type":"Tensor","shape":"(8, 128)","nan_count":2,"hist":[1,4,2]}\n'
  );
  assert.equal(parsed?.name, 'logits');
  assert.equal(parsed?.nan_count, 2);
  assert.deepEqual(parsed?.hist, [1, 4, 2]);

  const pins = [
    { id: '1', cellId: 'c1', label: '[1] plot A', kind: 'image', mime: 'image/png', content: 'aa', created: 1 },
    { id: '2', cellId: 'c2', label: '[2] table', kind: 'text', mime: 'text/plain', content: 'bb', created: 2 },
    { id: '3', cellId: 'c3', label: '[3] plot B', kind: 'svg', mime: 'image/svg+xml', content: '<svg/>', created: 3 }
  ];
  assert.deepEqual(visualPins(pins).map(p => p.id), ['1', '3']);
});

test('modularization helpers: signature stubs, companion paths, /extract & /modularize, and @file.py:Symbol queries', () => {
  assert.equal(companionModuleFor('2026-12-22.ipynb'), 'helpers/nb_2026_12_22_helpers.py');
  assert.equal(companionModuleFor('exp/sales-2025.ipynb'), 'helpers/sales_2025_helpers.py');

  const pureSrc = [
    'import numpy as np',
    'EPS = 1e-6',
    'def plot_ablation_grid(df: pd.DataFrame, baseline: float = 1.0):',
    '    return df',
    'class MetricMeter(object):',
    '    def update(self, v):',
    '        pass'
  ].join('\n');
  const sigs = extractPythonSignatures(pureSrc);
  assert.deepEqual(sigs.signatures, ['def plot_ablation_grid(df, baseline)', 'class MetricMeter(object)']);
  assert.equal(sigs.isPureDefinitions, true);

  const mixedSrc = pureSrc + '\nres = plot_ablation_grid(sales)';
  assert.equal(extractPythonSignatures(mixedSrc).isPureDefinitions, false);

  assert.deepEqual(parseSlashSubmission('/extract src/metrics.py'), { cmd: 'extract', rest: 'src/metrics.py' });
  assert.deepEqual(parseSlashSubmission('/modularize src/core'), { cmd: 'modularize', rest: 'src/core' });
  assert.deepEqual(parseSlashSubmission('/rewind'), { cmd: 'rewind', rest: '' });
  assert.deepEqual(parseSlashSubmission('/rewind 3'), { cmd: 'rewind', rest: '3' });
  assert.deepEqual(parseSlashSubmission('/rewind here'), { cmd: 'rewind', rest: 'here' });
  assert.equal(filterMentions(slashCandidates(), 'rew')[0].token, 'rewind');

  // Colon in @src/model.py:RotaryAttention stays inside activeMentionQuery!
  const symQ = activeMentionQuery('Refactor @src/model.py:Rotary', 29);
  assert.deepEqual(symQ, { mode: 'mention', start: 9, end: 29, query: 'src/model.py:Rotary' });
});

test('clean-up: plainCellMeta keeps helper folding and telemetry, drops turn bookkeeping', () => {
  assert.equal(plainCellMeta({ role: 'agent', agent: 'claude', turn: 't1', note: true }), null);
  assert.equal(plainCellMeta({}), null);
  assert.deepEqual(plainCellMeta({ role: 'agent', turn: 't1', helper: true, helper_folded: false }), {
    helper: true,
    helper_folded: false
  });
  const telemetry = { duration_ms: 1200, peak_vram_gb: 3.5 };
  assert.deepEqual(plainCellMeta({ role: 'agent', telemetry }), { telemetry });
  assert.deepEqual(plainCellMeta({ helper_folded: true }), null);
});

test('slash menu: commands that take arguments wait for them; /clean takes optional instructions', () => {
  const clean = slashCandidates().find(c => c.token === 'clean');
  assert.ok(clean && !clean.immediate, 'picking /clean puts it in the line instead of running it');
  for (const c of slashCandidates()) {
    assert.ok(!(c.immediate && c.label.includes(' ')), `${c.label} runs on pick but takes arguments`);
  }
  assert.ok(slashCandidates().find(c => c.token === 'reset').immediate);
  assert.equal(clean.label, '/clean [instructions]');
  assert.deepEqual(parseSlashSubmission('/clean keep the EDA plots'), { cmd: 'clean', rest: 'keep the EDA plots' });
});

test('project memory: output fingerprints ignore execution counts; metrics and config diffs', async () => {
  const { outputHash } = await import('../lib/util.js');
  const { numericMetrics, differingKeys, lowerIsBetter } = await import('../lib/util.js');
  const a = [{ output_type: 'execute_result', execution_count: 3, data: { 'text/plain': ['0.91'] }, metadata: {} }];
  const b = [{ output_type: 'execute_result', execution_count: 9, data: { 'text/plain': '0.91' }, metadata: { x: 1 } }];
  const c = [{ output_type: 'execute_result', execution_count: 9, data: { 'text/plain': '0.92' } }];
  assert.equal(outputHash(a), outputHash(b));
  assert.notEqual(outputHash(a), outputHash(c));
  assert.match(outputHash([]), /^[0-9a-f]{8}$/);
  const runs = [
    { id: '1', at: '', name: 'a', metrics: { acc: 0.8, loss: 0.5, note: 'x' }, config: { lr: 0.1, seed: 0 } },
    { id: '2', at: '', name: 'b', metrics: { acc: 0.9 }, config: { lr: 0.01, seed: 0 } }
  ];
  assert.deepEqual(numericMetrics(runs), ['acc', 'loss']);
  assert.deepEqual(differingKeys(runs), ['lr']);
  assert.ok(lowerIsBetter('val_loss') && !lowerIsBetter('val_acc'));
});

test('remote images in agent markdown become links; local and inline ones stay', async () => {
  const { defangRemoteImages: d } = await import('../lib/util.js');
  assert.equal(d('![plot](https://evil.example/x.png?d=SECRET)'), '[image: plot](https://evil.example/x.png?d=SECRET)');
  assert.equal(d('![a](<https://e.x/a b>)'), '[image: a](<https://e.x/a b>)');
  assert.equal(d('![a](//e.x/p.png "t")'), '[image: a](//e.x/p.png)');
  assert.equal(d('![r][1]\n\n[1]: https://e.x/i.png'), '[image: r][1]\n\n[1]: https://e.x/i.png');
  assert.match(d('<img src="https://e.x/?q=1">'), /^&lt;img/);
  assert.match(d('<IMG\nsrc=https://e.x/a>'), /^&lt;IMG/);
  for (const keep of [
    '![local](figs/loss.png)',
    '![d](data:image/png;base64,AAAA)',
    '![r][loc]\n\n[loc]: figs/a.png',
    '<img src="figs/a.png">',
    'see https://arxiv.org/abs/1 and [link](https://x.y)'
  ]) {
    assert.equal(d(keep), keep);
  }
});

test('the default agent falls back to one that is installed', () => {
  const agents = [
    { id: 'claude', label: 'Claude Code', available: false, models: [], default: {}, effort_label: 'Effort' },
    { id: 'agy', label: 'Antigravity', available: true, models: [], default: {}, effort_label: 'Thinking' }
  ];
  assert.equal(usableAgent(agents, 'claude'), 'agy');
  assert.equal(usableAgent(agents, 'agy'), 'agy');
  assert.equal(usableAgent([], 'claude'), 'claude', 'before the server says what is installed');
  agents[1].available = false;
  assert.equal(usableAgent(agents, 'claude'), 'claude', 'neither installed: keep the setting (its error explains)');
});
