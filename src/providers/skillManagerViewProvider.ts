import * as vscode from 'vscode';
import { SkillImporter } from '../skills/skillImporter';
import { SkillManager } from '../skills/skillManager';
import { DiscoveredSkill, SkillManagerSnapshot } from '../skills/types';

const TARGET_STATE_KEY = 'skillManager.selectedTarget';

type WebviewRequest =
  | { readonly type: 'refresh' }
  | { readonly type: 'selectTarget'; readonly targetId: string }
  | { readonly type: 'import' }
  | { readonly type: 'install'; readonly skillId: string }
  | { readonly type: 'update'; readonly skillId: string }
  | { readonly type: 'remove'; readonly skillName: string };

export class SkillManagerViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private viewDisposables: vscode.Disposable[] = [];
  private selectedTarget: string;
  private refreshSequence = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly manager: SkillManager,
    private readonly importer: SkillImporter,
    private readonly output: vscode.OutputChannel
  ) {
    this.selectedTarget = context.workspaceState.get<string>(TARGET_STATE_KEY, '');
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.viewDisposables.forEach(disposable => disposable.dispose());
    this.viewDisposables = [];
    this.view = view;
    view.webview.options = { enableScripts: true };
    this.viewDisposables.push(view.webview.onDidReceiveMessage(message => {
      void this.handleMessage(message);
    }));
    this.viewDisposables.push(view.onDidDispose(() => {
      this.viewDisposables.forEach(disposable => disposable.dispose());
      this.viewDisposables = [];
      if (this.view === view) {
        this.view = undefined;
      }
    }));
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.view) {
      return;
    }
    const refreshSequence = ++this.refreshSequence;
    try {
      const snapshot = await this.manager.getSnapshot(this.selectedTarget);
      if (refreshSequence !== this.refreshSequence || !this.view) {
        return;
      }
      this.selectedTarget = snapshot.selectedTarget;
      this.view.webview.html = render(snapshot);
    } catch (error) {
      if (refreshSequence === this.refreshSequence) {
        await this.showError('Unable to load Skill Manager', error);
      }
    }
  }

  private async handleMessage(value: unknown): Promise<void> {
    const request = parseRequest(value);
    if (!request) {
      return;
    }
    try {
      switch (request.type) {
        case 'refresh':
          await this.refresh();
          return;
        case 'selectTarget':
          this.selectedTarget = request.targetId;
          await this.context.workspaceState.update(TARGET_STATE_KEY, request.targetId);
          await this.refresh();
          return;
        case 'import':
          await this.importSkill();
          await this.refresh();
          return;
        case 'install':
          await this.manager.install(request.skillId, this.selectedTarget);
          await vscode.window.showInformationMessage('Skill installed successfully.');
          await this.refresh();
          return;
        case 'update':
          await this.updateSkill(request.skillId);
          await this.refresh();
          return;
        case 'remove':
          await this.removeSkill(request.skillName);
          await this.refresh();
          return;
      }
    } catch (error) {
      await this.showError('Skill Manager operation failed', error);
      await this.refresh();
    }
  }

  private async importSkill(): Promise<void> {
    const kind = await vscode.window.showQuickPick([
      { label: 'Local skill folder…', type: 'local' as const },
      { label: 'Public GitHub repository or directory URL…', type: 'github' as const }
    ], { title: 'Import a skill' });
    if (!kind) {
      return;
    }

    if (kind.type === 'local') {
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Import Skill Folder',
        title: 'Select a folder containing SKILL.md'
      });
      if (!selected?.[0]) {
        return;
      }
      await this.importer.importLocalFolder(selected[0]);
      await vscode.window.showInformationMessage('Skill saved to your local library. Click Install on its card to add it to the selected destination.');
    } else {
      const input = await vscode.window.showInputBox({
        title: 'Import from GitHub',
        prompt: 'Enter a public repository or /tree/branch/skill-directory URL',
        placeHolder: 'https://github.com/owner/repository/tree/main/path/to/skill',
        ignoreFocusOut: true,
        validateInput: value => {
          if (!value.trim()) {
            return 'Enter a GitHub repository or skill directory URL.';
          }
          try {
            const parsed = new URL(value.trim());
            return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'github.com'
              ? undefined
              : 'Use an https://github.com URL.';
          } catch {
            return 'Enter a valid https://github.com URL.';
          }
        }
      });
      if (input) {
        const skills = await this.importer.importGitHubRepository(input.trim());
        await vscode.window.showInformationMessage(`Saved ${skills.length} skill${skills.length === 1 ? '' : 's'} to your local library.`);
        let selected: DiscoveredSkill | undefined = skills[0];
        if (skills.length > 1) {
          const choice = await vscode.window.showQuickPick(
            skills.map(skill => ({
              label: skill.name,
              description: skill.description,
              detail: skill.source.label,
              skill
            })),
            { title: 'Choose a skill to install', placeHolder: 'Select a skill from this repository' }
          );
          selected = choice?.skill;
        }
        if (!selected) {
          await vscode.window.showInformationMessage('Repository added to the catalog. Install a skill from its card when ready.');
          return;
        }
        await this.manager.install(selected.id, this.selectedTarget);
        await vscode.window.showInformationMessage(`"${selected.name}" installed successfully.`);
      } else {
        return;
      }
    }
  }

  private async updateSkill(skillId: string): Promise<void> {
    const answer = await vscode.window.showWarningMessage(
      'Updating replaces the installed skill files. Local edits will be lost.',
      { modal: true },
      'Update'
    );
    if (answer !== 'Update') {
      return;
    }
    await this.manager.update(skillId, this.selectedTarget, true);
    await vscode.window.showInformationMessage('Skill updated successfully.');
  }

  private async removeSkill(skillName: string): Promise<void> {
    const answer = await vscode.window.showWarningMessage(
      `Remove the Skill Manager installation of "${skillName}"?`,
      { modal: true },
      'Remove'
    );
    if (answer !== 'Remove') {
      return;
    }
    await this.manager.remove(skillName, this.selectedTarget);
    await vscode.window.showInformationMessage(`"${skillName}" was removed.`);
  }

  private async showError(prefix: string, error: unknown): Promise<void> {
    const detail = error instanceof Error ? error.message : String(error);
    this.output.appendLine(`${prefix}: ${detail}`);
    await vscode.window.showErrorMessage(`${prefix}. ${detail}`);
  }
}

function parseRequest(value: unknown): WebviewRequest | undefined {
  if (typeof value !== 'object' || value === null || !('type' in value) || typeof value.type !== 'string') {
    return undefined;
  }
  const request = value as Record<string, unknown>;
  switch (request.type) {
    case 'refresh':
    case 'import':
      return { type: request.type };
    case 'selectTarget':
      return typeof request.targetId === 'string'
        ? { type: 'selectTarget', targetId: request.targetId }
        : undefined;
    case 'install':
    case 'update':
      return typeof request.skillId === 'string'
        ? { type: request.type, skillId: request.skillId }
        : undefined;
    case 'remove':
      return typeof request.skillName === 'string'
        ? { type: 'remove', skillName: request.skillName }
        : undefined;
    default:
      return undefined;
  }
}

function render(snapshot: SkillManagerSnapshot): string {
  const nonce = createNonce();
  const cards = snapshot.skills.map(skill => `
    <article class="card">
      <div class="card-copy">
        <div class="title-row"><strong>${escapeHtml(skill.name)}</strong>${skill.installed ? `<span class="badge">${skill.managed ? 'Managed' : 'Installed'}</span>` : ''}${skill.modified ? '<span class="badge warning">Modified</span>' : ''}</div>
        <p>${escapeHtml(skill.description)}</p>
        <small>${escapeHtml(skill.sourceLabel)}</small>
      </div>
      <div class="actions">
        ${skill.canInstall ? `<button data-action="install" data-id="${escapeHtml(skill.id)}">Install</button>` : ''}
        ${skill.canUpdate ? `<button data-action="update" data-id="${escapeHtml(skill.id)}">Update</button>` : ''}
        ${skill.canRemove ? `<button class="secondary" data-action="remove" data-name="${escapeHtml(skill.name)}">Remove</button>` : ''}
      </div>
    </article>`).join('');
  const warningMarkup = snapshot.warnings.length
    ? `<div class="notice">${snapshot.warnings.map(escapeHtml).join('<br>')}</div>`
    : '';
  const targetOptions = snapshot.targets.map(target =>
    `<option value="${escapeHtml(target.id)}" ${target.id === snapshot.selectedTarget ? 'selected' : ''}>${escapeHtml(target.label)}</option>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
  * { box-sizing: border-box; }
  body { padding: 10px 12px 18px; color: var(--vscode-foreground); font: var(--vscode-font); }
  header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
  h2 { font-size: 15px; font-weight: 600; margin: 0; }
  .toolbar { display: flex; gap: 6px; }
  button, select, input { color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 5px; font: inherit; }
  button { cursor: pointer; padding: 4px 8px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border-color: transparent; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { color: var(--vscode-foreground); background: transparent; border-color: var(--vscode-panel-border); }
  .search { width: 100%; padding: 6px 8px; margin-bottom: 8px; }
  .target { width: 100%; padding: 5px 7px; margin-bottom: 10px; }
  .card { display: flex; justify-content: space-between; gap: 8px; padding: 9px; margin: 0 0 7px; border: 1px solid var(--vscode-panel-border); border-radius: 7px; background: var(--vscode-sideBar-background); }
  .card-copy { min-width: 0; }
  .title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
  .title-row strong { overflow-wrap: anywhere; }
  p { color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.4; margin: 4px 0; }
  small { color: var(--vscode-descriptionForeground); font-size: 10px; overflow-wrap: anywhere; }
  .badge { border-radius: 9px; padding: 1px 5px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 10px; }
  .badge.warning { color: var(--vscode-editorWarning-foreground); }
  .actions { display: flex; flex: 0 0 auto; align-items: flex-start; gap: 4px; }
  .actions button { font-size: 11px; }
  .notice { padding: 7px; margin-bottom: 8px; color: var(--vscode-editorWarning-foreground); border: 1px solid var(--vscode-editorWarning-foreground); border-radius: 5px; font-size: 11px; }
  .empty { color: var(--vscode-descriptionForeground); font-size: 12px; }
  @media (max-width: 330px) { .card { flex-direction: column; } .actions { justify-content: flex-end; } }
</style>
</head>
<body>
  <header><h2>Skill Manager</h2><div class="toolbar"><button id="refresh" class="secondary" title="Refresh">↻</button><button id="import">Add</button></div></header>
  <input id="search" class="search" type="search" placeholder="Search skills" aria-label="Search skills">
  <select id="target" class="target" aria-label="Installation target">${targetOptions}</select>
  ${warningMarkup}
  <section id="skills">${cards || '<p class="empty">No skills found. Add a local folder or public GitHub source.</p>'}</section>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
    document.getElementById('import').addEventListener('click', () => vscode.postMessage({ type: 'import' }));
    document.getElementById('target').addEventListener('change', event => vscode.postMessage({ type: 'selectTarget', targetId: event.target.value }));
    document.getElementById('search').addEventListener('input', event => {
      const query = event.target.value.toLowerCase();
      document.querySelectorAll('.card').forEach(card => { card.hidden = !card.textContent.toLowerCase().includes(query); });
    });
    document.getElementById('skills').addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'remove') vscode.postMessage({ type: 'remove', skillName: button.dataset.name });
      else vscode.postMessage({ type: action, skillId: button.dataset.id });
    });
  </script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character] ?? character);
}

function createNonce(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}
