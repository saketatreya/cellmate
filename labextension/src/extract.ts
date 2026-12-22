/**
 * 1-Click "Extract to .py" modal dialog.
 *
 * Lets the researcher graduate functions/classes from active or selected
 * notebook cells into either a companion `helpers/<notebook>_helpers.py`
 * module or a project `src/...` module (new or append), with automatic AST
 * import closure and an optional checkbox to generate a sanity `pytest` test.
 */
import { IProjectModule } from './connection';
import { companionModuleFor, el } from './util.js';

export interface IExtractDialogOpts {
  nbPath: string;
  defaultPkg: string;
  existingModules: IProjectModule[];
  signatures: string[];
  onConfirm: (destPath: string, generateTest: boolean) => void;
}

function suggestProjectModulePath(defaultPkg: string, signatures: string[]): string {
  const pkg = (defaultPkg || 'src').replace(/\/+$/, '');
  if (signatures.length > 0) {
    const first = signatures[0];
    const m = /(?:def|class)\s+([A-Za-z_]\w*)/.exec(first);
    if (m) {
      const raw = m[1];
      // CamelCase -> snake_case or first segment of function name
      const snake = raw
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .replace(/^_+|_+$/g, '');
      const parts = snake.split('_').filter(p => !['compute', 'calc', 'get', 'make', 'build', 'run', 'plot'].includes(p));
      const stem = (parts[0] || snake || 'utils').slice(0, 24);
      return `${pkg}/${stem}.py`;
    }
  }
  return `${pkg}/utils.py`;
}

export function openExtractDialog(opts: IExtractDialogOpts): void {
  const companionPath = companionModuleFor(opts.nbPath);
  const projectPath = suggestProjectModulePath(opts.defaultPkg, opts.signatures);

  const backdrop = el('div', 'mate-lightbox-backdrop mate-extract-backdrop');
  backdrop.setAttribute('data-lm-suppress-shortcuts', '');
  const modal = el('div', 'mate-extract-modal');

  const hdr = el('div', 'mate-lightbox-hdr');
  hdr.append(el('span', 'mate-lightbox-title', 'Extract Cell Code to Python Module'));
  const closeX = el('button', 'mate-link', '×');
  closeX.type = 'button';
  closeX.style.fontSize = '16px';
  hdr.append(closeX);

  const sigBox = el('div', 'mate-extract-sigs');
  if (opts.signatures.length) {
    sigBox.textContent = `ƒ ${opts.signatures.slice(0, 5).join(' · ')}${opts.signatures.length > 5 ? ' …' : ''}`;
  } else {
    sigBox.textContent = 'Extracting top-level definitions and required imports from earlier cells';
  }

  // Destination tier buttons
  const tierRow = el('div', 'mate-extract-tiers');
  const compBtn = el('button', 'mate-choice-chip mate-selected', `Companion (${companionPath})`);
  compBtn.type = 'button';
  const projBtn = el('button', 'mate-choice-chip', `Project (${projectPath})`);
  projBtn.type = 'button';
  tierRow.append(compBtn, projBtn);

  // Path input
  const fieldLbl = el('label', 'mate-extract-lbl', 'Destination .py file (creates or appends cleanly):');
  const pathInput = el('input', 'mate-extract-input');
  pathInput.type = 'text';
  pathInput.value = companionPath;

  // Existing module quick-append chips (if project already has .py files)
  const existingBox = el('div', 'mate-extract-existing');
  const relevantExisting = opts.existingModules.filter(m => !m.path.endsWith('__init__.py')).slice(0, 6);
  if (relevantExisting.length) {
    existingBox.append(el('span', 'mate-extract-sub', 'Append to existing: '));
    for (const mod of relevantExisting) {
      const chip = el('button', 'mate-link', mod.path);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        pathInput.value = mod.path;
        compBtn.classList.toggle('mate-selected', mod.path === companionPath);
        projBtn.classList.toggle('mate-selected', mod.path !== companionPath);
        updatePreview();
      });
      existingBox.append(chip);
    }
  } else {
    existingBox.hidden = true;
  }

  const previewLine = el('div', 'mate-extract-preview');

  const updatePreview = () => {
    const raw = pathInput.value.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.py$/i, '');
    const dotted = raw ? raw.split('/').filter(Boolean).join('.') : 'helpers';
    previewLine.textContent = `Replaces cell with: from ${dotted} import …  (auto-copies needed imports)`;
  };
  updatePreview();

  compBtn.addEventListener('click', () => {
    pathInput.value = companionPath;
    compBtn.classList.add('mate-selected');
    projBtn.classList.remove('mate-selected');
    updatePreview();
    pathInput.focus();
  });
  projBtn.addEventListener('click', () => {
    pathInput.value = projectPath;
    projBtn.classList.add('mate-selected');
    compBtn.classList.remove('mate-selected');
    updatePreview();
    pathInput.focus();
    pathInput.select();
  });
  pathInput.addEventListener('input', updatePreview);

  // Optional pytest sanity test checkbox
  const testRow = el('label', 'mate-extract-check');
  const testCb = document.createElement('input');
  testCb.type = 'checkbox';
  testRow.append(testCb, el('span', '', 'Ask agent to generate & run a sanity pytest for extracted functions'));

  // Footer actions
  const foot = el('div', 'mate-extract-foot');
  const cancelBtn = el('button', 'mate-btn', 'Cancel');
  cancelBtn.type = 'button';
  const confirmBtn = el('button', 'mate-btn mate-btn-primary', 'Extract & import');
  confirmBtn.type = 'button';
  foot.append(cancelBtn, confirmBtn);

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
  };
  const submit = () => {
    const val = pathInput.value.trim();
    if (!val) {
      return;
    }
    const genTest = testCb.checked;
    close();
    opts.onConfirm(val, genTest);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && document.activeElement === pathInput) {
      e.preventDefault();
      e.stopPropagation();
      submit();
    }
  };

  closeX.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', submit);
  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) {
      close();
    }
  });
  document.addEventListener('keydown', onKey, true);

  modal.append(hdr, sigBox, tierRow, fieldLbl, pathInput, existingBox, previewLine, testRow, foot);
  backdrop.append(modal);
  document.body.append(backdrop);
  pathInput.focus();
}
