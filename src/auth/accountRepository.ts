import * as vscode from 'vscode';
import { GitHubAuth } from './githubAuth';
import { GitHubAccount } from '../types/account';

const IGNORED_ACCOUNTS_KEY = 'ignoredGitHubAccountIds';
const LAST_REQUESTED_ACCOUNT_KEY = 'lastRequestedGitHubAccountId';

export class AccountRepository {
  private readonly changes = new vscode.EventEmitter<void>();

  readonly onDidChange = this.changes.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly auth: GitHubAuth
  ) {
    context.subscriptions.push(
      this.changes,
      auth.onDidChangeSessions(() => this.changes.fire())
    );
  }

  async getAccounts(): Promise<readonly GitHubAccount[]> {
    const ignored = new Set(this.context.globalState.get<string[]>(IGNORED_ACCOUNTS_KEY, []));
    const accounts = await this.auth.getAccounts();
    return accounts.filter(account => !ignored.has(account.id));
  }

  async addAccount(): Promise<GitHubAccount> {
    const account = await this.auth.addAccount();
    const ignored = this.context.globalState.get<string[]>(IGNORED_ACCOUNTS_KEY, []);
    await this.context.globalState.update(
      IGNORED_ACCOUNTS_KEY,
      ignored.filter(id => id !== account.id)
    );
    this.changes.fire();
    return account;
  }

  async hideAccount(accountId: string): Promise<void> {
    const ignored = new Set(this.context.globalState.get<string[]>(IGNORED_ACCOUNTS_KEY, []));
    ignored.add(accountId);
    await this.context.globalState.update(IGNORED_ACCOUNTS_KEY, [...ignored]);

    if (this.getLastRequestedAccountId() === accountId) {
      await this.context.globalState.update(LAST_REQUESTED_ACCOUNT_KEY, undefined);
    }

    this.changes.fire();
  }

  getLastRequestedAccountId(): string | undefined {
    return this.context.globalState.get<string>(LAST_REQUESTED_ACCOUNT_KEY);
  }

  async rememberRequestedAccount(accountId: string): Promise<void> {
    await this.context.globalState.update(LAST_REQUESTED_ACCOUNT_KEY, accountId);
    this.changes.fire();
  }
}
