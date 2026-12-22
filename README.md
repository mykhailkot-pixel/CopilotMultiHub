# Copilot Account Switcher

This VS Code extension lists GitHub accounts managed by VS Code, supports adding an account through VS Code's GitHub authentication flow, and provides a status-bar button at the bottom-left plus an Activity Bar view.

## Important account-switching limitation

VS Code's public extension API can enumerate GitHub accounts and request GitHub authentication sessions. It does **not** expose an API to read or set another extension's preferred account. In particular, this extension cannot programmatically set or confirm the account used by `GitHub.copilot` or `GitHub.copilot-chat`.

The bottom-left button opens this extension's account picker. Each account shows its current-month AI credits, first as “Loading AI credit usage…” and then as the GitHub response arrives. Accounts for which GitHub doesn't return usage show an explanatory unavailable message. The picker also offers a shortcut to Copilot's `github.copilot.chat.toggleStatusMenu` command for sign-in and status actions.

As a fallback for older Copilot versions or missing status-menu support, the extension isolates a call to VS Code's internal `_manageAccountPreferencesForExtension` command. That fallback opens VS Code's account-preference picker but does not accept or verify a selected account. Copilot and Copilot Chat may have separate preferences, so manage them separately.

The status bar and view label the last account requested through this extension, **not** the account currently used by Copilot. VS Code does not expose that current preference to extensions.

## Accounts and privacy

- Adding an account uses `vscode.authentication.getSession('github', [], { forceNewSession: true })`; VS Code owns the browser OAuth flow and credential storage.
- Usage is requested from GitHub's documented user AI-credit billing endpoint using the account's existing VS Code authentication session. Access tokens are sent only in memory and are not stored by this extension.
- The billing usage endpoint reports usage billed directly to personal accounts. Organization- or enterprise-billed Copilot usage is excluded; for those accounts the picker explains that GitHub doesn't expose personal usage and offers a link to GitHub billing. The endpoint reports usage, not the plan allowance, so the picker shows credits used rather than guessing a remaining percentage.
- OAuth tokens are never persisted by this extension.
- Hiding an account only removes it from this extension's list. It does not sign the account out of VS Code.
- Avatar images are fetched from GitHub and cached in the extension's global storage.

## Placement

The Activity Bar view container is contributed through `viewsContainers.activitybar`. VS Code does not provide an extension contribution property to pin a custom Activity Bar container to its bottom. The extension also contributes a persistent left-aligned Status Bar item, which is the supported bottom-left placement.

## Development

```powershell
npm install
npm run compile
```

There are no automated tests or VS Code UI test harness in this project. Browser sign-in and account-preference behavior require manual testing inside VS Code with at least two GitHub accounts and both Copilot extensions installed.
