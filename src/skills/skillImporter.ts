import * as vscode from 'vscode';
import { parseGitHubLocation, GitHubSkillSourceService } from './githubSkillSource';
import { SkillLibrary } from './skillLibrary';
import { parseSkillMarkdown } from './skillParser';
import { DiscoveredSkill, SkillCatalogInput } from './types';
import { SkillRegistry } from './skillRegistry';

export class SkillImporter {
  constructor(
    private readonly registry: SkillRegistry,
    private readonly github: GitHubSkillSourceService,
    private readonly library: SkillLibrary
  ) {}

  async importLocalFolder(uri: vscode.Uri): Promise<void> {
    const markdownUri = vscode.Uri.joinPath(uri, 'SKILL.md');
    let markdown: string;
    try {
      markdown = new TextDecoder('utf-8', { fatal: true }).decode(
        await vscode.workspace.fs.readFile(markdownUri)
      );
    } catch (error) {
      throw new Error(`Selected folder must contain a readable SKILL.md. ${errorMessage(error)}`);
    }

    const parsed = parseSkillMarkdown(markdown, uri.path.split('/').filter(Boolean).at(-1) ?? '');
    if (!parsed.metadata) {
      throw new Error(`Invalid skill metadata: ${parsed.error ?? 'unknown parsing error'}`);
    }

    await this.library.saveLocalFolder(uri);
  }

  async importGitHubRepository(input: string): Promise<DiscoveredSkill[]> {
    const location = parseGitHubLocation(input);
    const canonicalUrl = location.ref
      ? `${location.repositoryUrl}/tree/${encodeURIComponent(location.ref)}${location.directory ? `/${location.directory.split('/').map(encodeURIComponent).join('/')}` : ''}`
      : location.repositoryUrl;
    const sources = await this.github.discover(canonicalUrl);
    await this.registry.addImportedSource({ kind: 'github', location: canonicalUrl });
    return this.library.saveGitHubSources(sources);
  }

  async addConfiguredSource(input: SkillCatalogInput): Promise<void> {
    if (input.kind === 'github') {
      await this.importGitHubRepository(input.location);
      return;
    }
    const uri = this.registry.resolveLocalUri(input.location);
    await this.importLocalFolder(uri);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
