import * as vscode from 'vscode';
import { GitHubAccount } from '../types/account';

export function createAccountItem(
  account: GitHubAccount,
  lastRequestedAccountId: string | undefined,
  checked: boolean,
  avatarUri?: vscode.Uri
): vscode.TreeItem {
  const isLastRequested = account.id === lastRequestedAccountId;
  const item = new vscode.TreeItem(account.label, vscode.TreeItemCollapsibleState.None);
  item.description = isLastRequested ? 'Last requested · active account not verified' : undefined;
  item.tooltip = isLastRequested
    ? `${account.label} — last requested by this switcher. VS Code does not expose Copilot's active account.`
    : account.label;
  item.iconPath = avatarUri ?? new vscode.ThemeIcon('account');
  item.checkboxState = checked
    ? vscode.TreeItemCheckboxState.Checked
    : vscode.TreeItemCheckboxState.Unchecked;
  item.contextValue = 'githubAccount';
  item.command = {
    command: 'copilotAccountSwitcher.selectAccount',
    title: 'Request account switch',
    arguments: [account.id]
  };
  return item;
}
