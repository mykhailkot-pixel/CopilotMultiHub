# Copilot Account Switcher

Manage GitHub accounts and AI agent skills from VS Code.

## GitHub accounts

- Add an account from the **GitHub Accounts** view. VS Code opens GitHub sign-in in your browser.
- Click the account-switcher button in the bottom-left status bar to choose an account and follow VS Code's Copilot account-preference menu.
- Check accounts in the **GitHub Accounts** list, then use **Switch Checked Accounts** in the view toolbar to walk through them one at a time. For each account, choose the Copilot extension and select the account in VS Code's preference picker before continuing.
- The account marked **Last requested · active account not verified** is the last one you asked this extension to use. VS Code does not let the extension confirm which account Copilot is currently using.
- The account picker may show AI credits used when GitHub makes that information available. Some account and billing types do not provide usage details.
- Hiding an account only removes it from this extension's list; it does not sign it out of VS Code.

## Skill Manager

Open **Skill Manager** in the **GitHub Accounts** view to browse and install skills.

- Add a skill from a local folder containing `SKILL.md` or from a public GitHub repository or skill-folder URL.
- Imported folders and GitHub skills are copied into a persistent local library managed by the extension. They remain available across workspaces and can be installed again without downloading the GitHub source.
- Choose a workspace destination (`.github/skills`, `.agents/skills`, or `.claude/skills`) or the user-level skills folder.
- Install, update, and remove skills from their cards. Updates and removals ask for confirmation; updates replace the installed files.
- The extension does not run scripts included with imported skills.

The user-level install folder defaults to `~/.agents/skills` and can be changed in the extension settings. Additional local folders and public GitHub sources can be added under **Copilot Account Switcher: Skill Manager Catalog**.
