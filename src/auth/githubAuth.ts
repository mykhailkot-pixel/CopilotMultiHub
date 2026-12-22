import * as vscode from 'vscode';
import { GitHubAccount } from '../types/account';

const GITHUB_PROVIDER_ID = 'github';

export class GitHubAuth {
  async getAccounts(): Promise<readonly GitHubAccount[]> {
    const accounts = await vscode.authentication.getAccounts(GITHUB_PROVIDER_ID);
    return accounts.map(({ id, label }) => ({ id, label }));
  }

  async addAccount(): Promise<GitHubAccount> {
    const session = await vscode.authentication.getSession(
      GITHUB_PROVIDER_ID,
      [],
      { forceNewSession: true }
    );

    return {
      id: session.account.id,
      label: session.account.label
    };
  }

  async getSession(account: GitHubAccount): Promise<vscode.AuthenticationSession | undefined> {
    return vscode.authentication.getSession(
      GITHUB_PROVIDER_ID,
      [],
      {
        account: { id: account.id, label: account.label },
        silent: true
      }
    );
  }

  onDidChangeSessions(listener: () => void): vscode.Disposable {
    return vscode.authentication.onDidChangeSessions(listener);
  }
}
