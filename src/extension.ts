import * as vscode from 'vscode';
import { AccountRepository } from './auth/accountRepository';
import { GitHubAuth } from './auth/githubAuth';
import { AccountViewProvider } from './providers/accountViewProvider';
import { AccountSwitchService } from './services/accountSwitchService';
import { AiCreditUsage, AiCreditUsageService } from './services/aiCreditUsageService';
import { CopilotIntegration } from './services/copilotIntegration';
import { CopilotTarget, GitHubAccount } from './types/account';
import { SkillManagerViewProvider } from './providers/skillManagerViewProvider';
import { GitHubSkillSourceService } from './skills/githubSkillSource';
import { SkillImporter } from './skills/skillImporter';
import { SkillInstaller } from './skills/skillInstaller';
import { SkillLibrary } from './skills/skillLibrary';
import { SkillManager } from './skills/skillManager';
import { SkillRegistry } from './skills/skillRegistry';

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Copilot Account Switcher');
  const auth = new GitHubAuth();
  const accounts = new AccountRepository(context, auth);
  const creditUsage = new AiCreditUsageService(auth);
  const copilot = new CopilotIntegration();
  const switchService = new AccountSwitchService(accounts, copilot);
  const viewProvider = new AccountViewProvider(context, accounts, output);
  const githubSkillSource = new GitHubSkillSourceService();
  const skillRegistry = new SkillRegistry(context, githubSkillSource);
  const skillInstaller = new SkillInstaller(githubSkillSource);
  const skillLibrary = new SkillLibrary(context, githubSkillSource);
  const skillManager = new SkillManager(skillRegistry, skillInstaller, skillLibrary);
  const skillImporter = new SkillImporter(skillRegistry, githubSkillSource, skillLibrary);
  const skillViewProvider = new SkillManagerViewProvider(context, skillManager, skillImporter, output);
  const skillView = vscode.window.registerWebviewViewProvider(
    'copilotAccountSwitcher.skills',
    skillViewProvider
  );
  const treeView = vscode.window.createTreeView('copilotAccountSwitcher.accounts', {
    treeDataProvider: viewProvider,
    manageCheckboxStateManually: true,
    showCollapseAll: false
  });
  const statusItem = vscode.window.createStatusBarItem(
    'copilotAccountSwitcher.status',
    vscode.StatusBarAlignment.Left,
    1000
  );

  statusItem.command = 'copilotAccountSwitcher.openAccountPicker';
  statusItem.text = '$(github) GitHub Accounts';
  statusItem.tooltip = 'Select a GitHub account or manage Copilot account preferences';
  statusItem.show();

  context.subscriptions.push(
    output,
    treeView,
    treeView.onDidChangeCheckboxState(event => {
      void viewProvider.setCheckboxState(event.items).catch(error => {
        void showError('Unable to update checked accounts', error);
      });
    }),
    statusItem,
    skillView
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('copilotAccountSwitcher.switchCheckedAccounts', async () => {
      await switchCheckedAccounts(accounts, viewProvider, switchService);
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.openSkillManager', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.copilotAccountSwitcher');
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.openAccountPicker', async () => {
      await openNativeCopilotSwitchMenu(copilot, accounts, switchService, creditUsage);
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.addAccount', async () => {
      await addAccount(accounts, output);
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.removeAccount', async () => {
      await hideAccount(accounts);
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.selectAccount', async (accountId: unknown) => {
      try {
        if (typeof accountId !== 'string') {
          throw new Error('The selected GitHub account is invalid. Refresh the account list and try again.');
        }
        const account = (await accounts.getAccounts()).find(candidate => candidate.id === accountId);
        if (!account) {
          await vscode.window.showWarningMessage(
            'That GitHub account is no longer available. Refresh the account list or sign in again.'
          );
          viewProvider.refresh();
          return;
        }
        await switchService.requestSwitch(account);
      } catch (error) {
        await showError('Unable to request the account preference change', error);
      }
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.manageCopilotPreference', async () => {
      await openNativePreferencePicker(copilot, 'copilot');
    }),
    vscode.commands.registerCommand('copilotAccountSwitcher.manageCopilotChatPreference', async () => {
      await openNativePreferencePicker(copilot, 'copilotChat');
    })
  );

  context.subscriptions.push(accounts.onDidChange(() => {
    void updateStatusItem(accounts, statusItem, output);
  }));
  void updateStatusItem(accounts, statusItem, output);
}

async function switchCheckedAccounts(
  accounts: AccountRepository,
  viewProvider: AccountViewProvider,
  switchService: AccountSwitchService
): Promise<void> {
  try {
    const checkedIds = new Set(viewProvider.getCheckedAccountIds());
    const selectedAccounts = (await accounts.getAccounts())
      .filter(account => checkedIds.has(account.id));
    if (!selectedAccounts.length) {
      await vscode.window.showInformationMessage('Check one or more GitHub accounts first.');
      return;
    }

    for (const [index, account] of selectedAccounts.entries()) {
      const targetLabel = await switchService.requestSwitch(account, false);
      if (!targetLabel) {
        return;
      }

      if (index < selectedAccounts.length - 1) {
        const answer = await vscode.window.showInformationMessage(
          `Select "${account.label}" in the ${targetLabel} account-preference picker. When finished, continue to the next checked account.`,
          'Continue',
          'Stop'
        );
        if (answer !== 'Continue') {
          return;
        }
      }
    }

    await vscode.window.showInformationMessage(
      'Finished opening account-preference pickers for the checked accounts. VS Code does not let this extension verify the selected accounts.'
    );
  } catch (error) {
    await showError('Unable to process checked GitHub accounts', error);
  }
}

async function openNativeCopilotSwitchMenu(
  copilot: CopilotIntegration,
  accounts: AccountRepository,
  switchService: AccountSwitchService,
  creditUsage: AiCreditUsageService
): Promise<void> {
  try {
    await openAccountPicker(accounts, switchService, creditUsage, copilot);
  } catch (error) {
    await showError('Unable to open Copilot account switching', error);
  }
}

async function openAccountPicker(
  accounts: AccountRepository,
  switchService: AccountSwitchService,
  creditUsage: AiCreditUsageService,
  copilot: CopilotIntegration
): Promise<void> {
  try {
    const availableAccounts = await accounts.getAccounts();
    const picker = vscode.window.createQuickPick<AccountPickerItem>();
    const subscriptions: vscode.Disposable[] = [];
    let isOpen = true;

    picker.title = 'GitHub accounts · AI credits used this month';
    picker.placeholder = 'Choose an account to manage its Copilot preference';
    picker.items = createAccountPickerItems(availableAccounts, undefined, accounts);
    picker.show();

    subscriptions.push(picker.onDidAccept(() => {
      const selected = picker.selectedItems[0];
      picker.hide();
      if (selected) {
        void handleAccountPickerSelection(selected, accounts, switchService, copilot);
      }
    }));
    subscriptions.push(picker.onDidHide(() => {
      isOpen = false;
      picker.dispose();
      subscriptions.forEach(subscription => subscription.dispose());
    }));

    void Promise.all(availableAccounts.map(account => creditUsage.getCurrentMonthUsage(account)))
      .then(usages => {
        if (isOpen) {
        picker.items = createAccountPickerItems(availableAccounts, usages, accounts);
        }
      });
  } catch (error) {
    await showError('Unable to open the GitHub account list', error);
  }
}

type AccountPickerItem = vscode.QuickPickItem & {
  readonly account?: GitHubAccount;
  readonly action?: 'add' | 'billing' | 'copilot';
};

function createAccountPickerItems(
  accounts: readonly GitHubAccount[],
  usages: readonly AiCreditUsage[] | undefined,
  repository: AccountRepository
): AccountPickerItem[] {
  const items = accounts.map((account, index): AccountPickerItem => {
    const usage = usages?.[index];
    const usageDescription = !usage
      ? 'Loading AI credit usage…'
      : usage.available
        ? `${formatCredits(usage.creditsUsed)} AI credits used this month`
        : usage.reason;
    const lastRequested = account.id === repository.getLastRequestedAccountId()
      ? 'Last requested here (not verified)'
      : undefined;

    return {
      label: account.label,
      description: [usageDescription, lastRequested].filter(Boolean).join(' · '),
      account
    };
  });

  if (items.length) {
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
  }
  items.push({ label: '$(add) Add GitHub account…', action: 'add' });
  items.push({ label: '$(link-external) Open GitHub billing & usage', action: 'billing' });
  items.push({ label: '$(account) Open Copilot sign-in/status menu', action: 'copilot' });
  return items;
}

async function handleAccountPickerSelection(
  selected: AccountPickerItem,
  accounts: AccountRepository,
  switchService: AccountSwitchService,
  copilot: CopilotIntegration
): Promise<void> {
  try {
    if (selected.action === 'add') {
      await addAccount(accounts);
    } else if (selected.action === 'billing') {
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/settings/billing'));
    } else if (selected.action === 'copilot') {
      if (!await copilot.openCopilotStatusMenu()) {
        await vscode.window.showWarningMessage('The Copilot status menu is not available in this VS Code installation.');
      }
    } else if (selected.account) {
      await switchService.requestSwitch(selected.account);
    }
  } catch (error) {
    await showError('Unable to handle the selected GitHub account', error);
  }
}

function formatCredits(credits: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(credits);
}

async function addAccount(accounts: AccountRepository, output?: vscode.OutputChannel): Promise<void> {
  try {
    const account = await accounts.addAccount();
    output?.appendLine(`Added GitHub account ${account.label}.`);
    await vscode.window.showInformationMessage(`GitHub account "${account.label}" is available.`);
  } catch (error) {
    if (isCancellation(error)) {
      return;
    }
    await showError('Unable to add a GitHub account', error);
  }
}

async function hideAccount(accounts: AccountRepository): Promise<void> {
  try {
    const availableAccounts = await accounts.getAccounts();
    if (availableAccounts.length === 0) {
      await vscode.window.showInformationMessage(
        'There are no GitHub accounts in this switcher. Add an account first.'
      );
      return;
    }

    const selected = await vscode.window.showQuickPick(
      availableAccounts.map(account => ({ label: account.label, account })),
      { title: 'Hide GitHub account from this switcher', placeHolder: 'Choose an account to hide' }
    );
    if (selected) {
      await accounts.hideAccount(selected.account.id);
      await vscode.window.showInformationMessage(
        `"${selected.account.label}" was hidden from this switcher. It remains signed in to VS Code.`
      );
    }
  } catch (error) {
    await showError('Unable to hide the GitHub account', error);
  }
}

async function openNativePreferencePicker(
  integration: CopilotIntegration,
  target: CopilotTarget
): Promise<void> {
  try {
    const label = await integration.openAccountPreferencePicker(target);
    await vscode.window.showInformationMessage(
      `VS Code's ${label} account-preference picker is open. Choose the GitHub account there.`
    );
  } catch (error) {
    await showError('Unable to manage the Copilot account preference', error);
  }
}

async function updateStatusItem(
  accounts: AccountRepository,
  statusItem: vscode.StatusBarItem,
  output: vscode.OutputChannel
): Promise<void> {
  try {
    const lastRequestedId = accounts.getLastRequestedAccountId();
    const selected = (await accounts.getAccounts()).find(account => account.id === lastRequestedId);
    statusItem.text = selected
      ? `$(github) ${selected.label} (last requested)`
      : '$(github) GitHub Accounts';
    statusItem.tooltip = selected
      ? `Last requested here: ${selected.label}. Copilot's actual account is not exposed by VS Code.`
      : 'Select a GitHub account or manage Copilot account preferences';
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    output.appendLine(`Unable to update account status: ${detail}`);
    statusItem.text = '$(warning) GitHub Accounts';
    statusItem.tooltip = `GitHub accounts are unavailable: ${detail}`;
  }
}

async function showError(prefix: string, error: unknown): Promise<void> {
  const detail = error instanceof Error ? error.message : String(error);
  await vscode.window.showErrorMessage(`${prefix}. ${detail}`);
}

function isCancellation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string'
    ? error.code
    : '';
  return /cancel(?:led|ed)?|abort/i.test(`${code} ${message}`);
}

export function deactivate(): void {}
