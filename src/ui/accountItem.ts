import * as vscode from 'vscode';
import { GitHubAccount } from '../types/account';

export function createAccountItem(
  account: GitHubAccount,
  lastRequestedAccountId: string | undefined,
  avatarUri?: vscode.Uri
): vscode.TreeItem {
  const isLastRequested = account.id === lastRequestedAccountId;
  const item = new vscode.TreeItem(account.label, vscode.TreeItemCollapsibleState.None);
  item.description = isLastRequested ? 'Last requested here (not verified)' : undefined;
  item.tooltip = isLastRequested
    ? `${account.label} — last requested by this switcher; actual Copilot preference is not available`
    : account.label;
  item.iconPath = avatarUri ?? new vscode.ThemeIcon('account');
  item.contextValue = 'githubAccount';
  item.command = {
    command: 'copilotAccountSwitcher.selectAccount',
    title: 'Request account switch',
    arguments: [account.id]
  };
  return item;
}
