import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { GitHubSkillSourceService } from './githubSkillSource';
import { parseSkillMarkdown } from './skillParser';
import {
  DiscoveredSkill,
  GitHubSkillSource,
  LocalSkillSource,
  SkillCatalogInput,
  SkillTarget,
  SkillTargetId
} from './types';

const IMPORTED_SOURCES_KEY = 'skillManager.importedSources';
const TARGET_DIRECTORIES = [
  { id: '.github/skills', label: '.github/skills' },
  { id: '.agents/skills', label: '.agents/skills' },
  { id: '.claude/skills', label: '.claude/skills' }
] as const;

export interface SkillDiscoveryResult {
  readonly skills: readonly DiscoveredSkill[];
  readonly warnings: readonly string[];
}

export class SkillRegistry {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly github: GitHubSkillSourceService
  ) {}

  getTargets(): SkillTarget[] {
    const targets: SkillTarget[] = [];
    for (const [index, folder] of (vscode.workspace.workspaceFolders ?? []).entries()) {
      for (const directory of TARGET_DIRECTORIES) {
        targets.push({
          id: `workspace:${index}:${directory.id}`,
          label: `${folder.name} · ${directory.label}`,
          directory: vscode.Uri.joinPath(folder.uri, ...directory.id.split('/')),
          scope: 'workspace'
        });
      }
    }

    const expandedGlobalDirectory = this.expandHome(
      vscode.workspace.getConfiguration('skillManager').get<string>('globalDirectory', '~/.agents/skills')
    );
    const globalDirectory = path.isAbsolute(expandedGlobalDirectory)
      ? expandedGlobalDirectory
      : path.resolve(expandedGlobalDirectory);
    targets.push({
      id: 'global',
      label: `User · ${globalDirectory}`,
      directory: vscode.Uri.file(globalDirectory),
      scope: 'global'
    });
    return targets;
  }

  getTarget(targetId: SkillTargetId | undefined): SkillTarget {
    const targets = this.getTargets();
    return targets.find(target => target.id === targetId)
      ?? targets.find(target => target.id === 'workspace:0:.github/skills')
      ?? targets[0];
  }

  resolveLocalUri(location: string): vscode.Uri {
    if (/^file:/i.test(location)) {
      return vscode.Uri.parse(location);
    }
    const expanded = this.expandHome(location);
    if (path.isAbsolute(expanded)) {
      return vscode.Uri.file(expanded);
    }
    const workspace = vscode.workspace.workspaceFolders?.[0];
    return workspace
      ? vscode.Uri.joinPath(workspace.uri, expanded)
      : vscode.Uri.file(path.resolve(expanded));
  }

  async getCatalogInputs(): Promise<readonly SkillCatalogInput[]> {
    const configured = vscode.workspace.getConfiguration('skillManager').get<string[]>('catalog', []);
    const imported = this.context.globalState.get<SkillCatalogInput[]>(IMPORTED_SOURCES_KEY, []);
    const combined = [...configured.map(location => this.inputFromLocation(location)), ...imported];
    const seen = new Set<string>();
    return combined.filter(source => {
      const location = source.kind === 'github' ? source.location.toLowerCase() : source.location;
      const key = `${source.kind}:${location}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  async addImportedSource(source: SkillCatalogInput): Promise<void> {
    const existing = this.context.globalState.get<SkillCatalogInput[]>(IMPORTED_SOURCES_KEY, []);
    if (existing.some(item => item.kind === source.kind && item.location === source.location)) {
      return;
    }
    await this.context.globalState.update(IMPORTED_SOURCES_KEY, [...existing, source]);
  }

  async discover(): Promise<SkillDiscoveryResult> {
    const skills: DiscoveredSkill[] = [];
    const warnings: string[] = [];
    const sources = await this.getCatalogInputs();

    for (const source of sources) {
      try {
        if (source.kind === 'github') {
          const remoteSkills = await this.github.discover(source.location);
          skills.push(...remoteSkills.map(skill => fromGitHubSource(skill)));
        } else {
          skills.push(...await this.discoverLocal(this.resolveLocalUri(source.location), warnings));
        }
      } catch (error) {
        warnings.push(`${source.location}: ${errorMessage(error)}`);
      }
    }

    const unique = new Map<string, DiscoveredSkill>();
    for (const skill of skills) {
      if (!unique.has(skill.id)) {
        unique.set(skill.id, skill);
      }
    }
    return { skills: [...unique.values()], warnings };
  }

  private async discoverLocal(root: vscode.Uri, warnings: string[]): Promise<DiscoveredSkill[]> {
    const rootSkill = await this.readLocalSkill(root);
    if (rootSkill) {
      return [rootSkill];
    }

    const entries = await vscode.workspace.fs.readDirectory(root);
    const skills: DiscoveredSkill[] = [];
    for (const [name, type] of entries) {
      if ((type & vscode.FileType.Directory) === 0) {
        continue;
      }
      const folder = vscode.Uri.joinPath(root, name);
      try {
        const skill = await this.readLocalSkill(folder);
        if (skill) {
          skills.push(skill);
        }
      } catch (error) {
        warnings.push(`${folder.toString()}: ${errorMessage(error)}`);
      }
    }
    return skills;
  }

  private async readLocalSkill(directory: vscode.Uri): Promise<DiscoveredSkill | undefined> {
    const markdownUri = vscode.Uri.joinPath(directory, 'SKILL.md');
    let markdown: string;
    try {
      markdown = new TextDecoder('utf-8', { fatal: true }).decode(
        await vscode.workspace.fs.readFile(markdownUri)
      );
    } catch (error) {
      if (isFileNotFound(error)) {
        return undefined;
      }
      throw error;
    }

    const folderName = directory.path.split('/').filter(Boolean).at(-1) ?? '';
    const parsed = parseSkillMarkdown(markdown, folderName);
    if (!parsed.metadata) {
      throw new Error(`${directory.toString()}: ${parsed.error ?? 'invalid skill metadata'}`);
    }

    const source: LocalSkillSource = {
      kind: 'local',
      id: `local:${directory.toString()}`,
      label: directory.toString(),
      uri: directory
    };
    return { id: source.id, source, ...parsed.metadata };
  }

  private inputFromLocation(location: string): SkillCatalogInput {
    return /^https:\/\/github\.com\//i.test(location)
      ? { kind: 'github', location }
      : { kind: 'local', location };
  }

  private expandHome(value: string): string {
    if (value === '~') {
      return os.homedir();
    }
    if (value.startsWith('~/') || value.startsWith('~\\')) {
      return path.join(os.homedir(), value.slice(2));
    }
    return value;
  }
}

function fromGitHubSource(source: GitHubSkillSource): DiscoveredSkill {
  return {
    id: source.id,
    source,
    name: source.name,
    description: source.description
  };
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof vscode.FileSystemError && error.code === 'FileNotFound';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
