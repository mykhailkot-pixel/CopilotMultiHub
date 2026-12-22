import * as https from 'node:https';
import { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { AccountRepository } from '../auth/accountRepository';
import { GitHubAccount } from '../types/account';
import { createAccountItem } from '../ui/accountItem';

const MAX_AVATAR_BYTES = 512 * 1024;
const MAX_AVATAR_REDIRECTS = 4;
const CHECKED_ACCOUNTS_KEY = 'checkedGitHubAccountIds';

export class AccountViewProvider implements vscode.TreeDataProvider<GitHubAccount> {
  private readonly changes = new vscode.EventEmitter<GitHubAccount | undefined>();
  private readonly avatarUris = new Map<string, vscode.Uri>();
  private readonly checkedAccountIds: Set<string>;

  readonly onDidChangeTreeData = this.changes.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly accounts: AccountRepository,
    private readonly output: vscode.OutputChannel
  ) {
    this.checkedAccountIds = new Set(context.globalState.get<string[]>(CHECKED_ACCOUNTS_KEY, []));
    context.subscriptions.push(
      this.changes,
      accounts.onDidChange(() => this.refresh())
    );
  }

  refresh(): void {
    this.changes.fire(undefined);
  }

  getTreeItem(account: GitHubAccount): vscode.TreeItem {
    return createAccountItem(
      account,
      this.accounts.getLastRequestedAccountId(),
      this.checkedAccountIds.has(account.id),
      this.avatarUris.get(account.id)
    );
  }

  getCheckedAccountIds(): readonly string[] {
    return [...this.checkedAccountIds];
  }

  async setCheckboxState(items: ReadonlyArray<[GitHubAccount, vscode.TreeItemCheckboxState]>): Promise<void> {
    const previousSelection = new Set(this.checkedAccountIds);
    for (const [account, state] of items) {
      if (state === vscode.TreeItemCheckboxState.Checked) {
        this.checkedAccountIds.add(account.id);
      } else {
        this.checkedAccountIds.delete(account.id);
      }
    }

    try {
      const availableIds = new Set((await this.accounts.getAccounts()).map(account => account.id));
      for (const accountId of this.checkedAccountIds) {
        if (!availableIds.has(accountId)) {
          this.checkedAccountIds.delete(accountId);
        }
      }
      await this.context.globalState.update(CHECKED_ACCOUNTS_KEY, [...this.checkedAccountIds]);
      this.refresh();
    } catch (error) {
      this.checkedAccountIds.clear();
      previousSelection.forEach(accountId => this.checkedAccountIds.add(accountId));
      this.refresh();
      const detail = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Unable to save checked GitHub accounts: ${detail}`);
      throw error;
    }
  }

  async getChildren(): Promise<GitHubAccount[]> {
    try {
      const accounts = [...await this.accounts.getAccounts()];
      await Promise.all(accounts.map(account => this.cacheAvatar(account)));
      return accounts;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Unable to load GitHub accounts: ${detail}`);
      void vscode.window.showErrorMessage(
        `Unable to load GitHub accounts. Check that VS Code's GitHub authentication provider is available. ${detail}`
      );
      throw error;
    }
  }

  private async cacheAvatar(account: GitHubAccount): Promise<void> {
    if (this.avatarUris.has(account.id)) {
      return;
    }

    try {
      const image = await downloadAvatar(account.label);
      const avatarDirectory = vscode.Uri.joinPath(this.context.globalStorageUri, 'avatars');
      await vscode.workspace.fs.createDirectory(avatarDirectory);
      const filename = `${createHash('sha256').update(account.id).digest('hex')}.png`;
      const avatarUri = vscode.Uri.joinPath(avatarDirectory, filename);
      await vscode.workspace.fs.writeFile(avatarUri, image);
      this.avatarUris.set(account.id, avatarUri);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`Unable to load avatar for ${account.label}: ${detail}`);
    }
  }
}

function downloadAvatar(login: string, redirects = 0): Promise<Buffer> {
  return downloadUrl(new URL(`https://github.com/${encodeURIComponent(login)}.png?size=48`), redirects);
}

function downloadUrl(url: URL, redirects: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'User-Agent': 'copilot-account-switcher' } }, response => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= MAX_AVATAR_REDIRECTS) {
          reject(new Error('GitHub returned an invalid avatar redirect.'));
          return;
        }
        const redirectUrl = new URL(location, url);
        if (redirectUrl.protocol !== 'https:') {
          reject(new Error('GitHub returned a non-HTTPS avatar URL.'));
          return;
        }
        void downloadUrl(redirectUrl, redirects + 1).then(resolve, reject);
        return;
      }

      if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('image/')) {
        response.resume();
        reject(new Error(`GitHub avatar request returned HTTP ${response.statusCode ?? 'unknown'}.`));
        return;
      }
      collectResponse(response, request, resolve, reject);
    });

    request.setTimeout(5000, () => request.destroy(new Error('GitHub avatar request timed out.')));
    request.on('error', reject);
  });
}

function collectResponse(
  response: IncomingMessage,
  request: ReturnType<typeof https.get>,
  resolve: (value: Buffer) => void,
  reject: (reason: Error) => void
): void {
  const chunks: Buffer[] = [];
  let byteCount = 0;

  response.on('data', (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteCount += buffer.length;
    if (byteCount > MAX_AVATAR_BYTES) {
      request.destroy(new Error('GitHub avatar exceeds the size limit.'));
      return;
    }
    chunks.push(buffer);
  });
  response.on('end', () => resolve(Buffer.concat(chunks)));
  response.on('error', reject);
}
