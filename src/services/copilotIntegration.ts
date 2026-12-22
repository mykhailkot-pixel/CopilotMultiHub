import * as vscode from 'vscode';
import { CopilotTarget } from '../types/account';

const NATIVE_ACCOUNT_PREFERENCE_COMMAND = '_manageAccountPreferencesForExtension';
const GITHUB_PROVIDER_ID = 'github';

const TARGETS: Record<CopilotTarget, { extensionId: string; label: string }> = {
  copilot: {
    extensionId: 'GitHub.copilot',
    label: 'GitHub Copilot'
  },
  copilotChat: {
    extensionId: 'GitHub.copilot-chat',
    label: 'GitHub Copilot Chat'
  }
};

export class CopilotIntegration {
  async openCopilotStatusMenu(): Promise<boolean> {
    const copilotChat = vscode.extensions.getExtension('GitHub.copilot-chat');
    if (!copilotChat) {
      return false;
    }

    try {
      await vscode.commands.executeCommand('github.copilot.chat.toggleStatusMenu');
      return true;
    } catch {
      return false;
    }
  }

  async openAccountPreferencePicker(target: CopilotTarget): Promise<string> {
    const { extensionId, label } = TARGETS[target];
    if (!vscode.extensions.getExtension(extensionId)) {
      throw new Error(
        `${label} is not installed. Install ${extensionId} and try again.`
      );
    }

    try {
      await vscode.commands.executeCommand(
        NATIVE_ACCOUNT_PREFERENCE_COMMAND,
        extensionId,
        GITHUB_PROVIDER_ID
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `VS Code could not open the ${label} account-preference picker. ` +
        `This depends on an internal VS Code command and may not be available in this version. ${detail}`,
        { cause: error }
      );
    }

    return label;
  }
}
