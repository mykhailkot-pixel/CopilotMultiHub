import * as vscode from 'vscode';
import { AccountRepository } from '../auth/accountRepository';
import { CopilotIntegration } from './copilotIntegration';
import { CopilotTarget, GitHubAccount } from '../types/account';

const TARGET_CHOICES: readonly vscode.QuickPickItem[] = [
  {
    label: 'GitHub Copilot',
    description: 'Open its VS Code account-preference picker'
  },
  {
    label: 'GitHub Copilot Chat',
    description: 'Open its VS Code account-preference picker'
  }
];

export class AccountSwitchService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly copilot: CopilotIntegration
  ) {}

  async requestSwitch(account: GitHubAccount, showNotice = true): Promise<string | undefined> {
    const choice = await vscode.window.showQuickPick(TARGET_CHOICES, {
      title: `Open account preferences for ${account.label}`,
      placeHolder: 'Copilot and Copilot Chat have separate account preferences'
    });
    if (!choice) {
      return undefined;
    }

    const target: CopilotTarget = choice.label === 'GitHub Copilot'
      ? 'copilot'
      : 'copilotChat';
    const targetLabel = await this.copilot.openAccountPreferencePicker(target);
    await this.accounts.rememberRequestedAccount(account.id);

    if (showNotice) {
      await vscode.window.showInformationMessage(
        `VS Code's ${targetLabel} account picker is open. Select "${account.label}" there. ` +
        'Repeat for the other Copilot extension if needed. VS Code does not expose the result to this extension.'
      );
    }
    return targetLabel;
  }
}
