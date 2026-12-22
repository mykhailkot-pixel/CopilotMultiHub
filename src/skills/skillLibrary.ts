import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { GitHubSkillSourceService } from './githubSkillSource';
import { parseSkillMarkdown } from './skillParser';
import {
  DiscoveredSkill,
  GitHubSkillSource,
  LocalSkillSource,
  SkillFiles,
  SkillMetadata
} from './types';

interface LibraryEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly sourceLabel: string;
}

const LIBRARY_DIRECTORY = 'skill-library';
const ENTRY_FILE = 'library-entry.json';

export class SkillLibrary {
  private readonly root: vscode.Uri;

  constructor(
    context: vscode.ExtensionContext,
    private readonly github: GitHubSkillSourceService
  ) {
    this.root = vscode.Uri.joinPath(context.globalStorageUri, LIBRARY_DIRECTORY);
  }

  async saveLocalFolder(uri: vscode.Uri): Promise<DiscoveredSkill> {
    const markdown = await readText(vscode.Uri.joinPath(uri, 'SKILL.md'));
    const folderName = uri.path.split('/').filter(Boolean).at(-1) ?? '';
    const parsed = parseSkillMarkdown(markdown, folderName);
    if (!parsed.metadata) {
      throw new Error(`Invalid skill metadata: ${parsed.error ?? 'unknown parsing error'}`);
    }

    const files = await readDirectoryFiles(uri);
    const source: LocalSkillSource = {
      kind: 'local',
      id: `local:${uri.toString()}`,
      label: uri.fsPath || uri.toString(),
      uri
    };
    return this.save(source, parsed.metadata, files);
  }

  async saveGitHubSources(sources: readonly GitHubSkillSource[]): Promise<DiscoveredSkill[]> {
    const saved: DiscoveredSkill[] = [];
    for (const source of sources) {
      const files = await this.github.downloadSkill(source);
      const markdown = new TextDecoder('utf-8', { fatal: true }).decode(files.files.get('SKILL.md') ?? new Uint8Array());
      const parsed = parseSkillMarkdown(markdown, source.name);
      if (!parsed.metadata) {
        throw new Error(`Invalid skill metadata from ${source.label}: ${parsed.error ?? 'unknown parsing error'}`);
      }
      saved.push(await this.save(source, parsed.metadata, files));
    }
    return saved;
  }

  async getSkills(): Promise<DiscoveredSkill[]> {
    if (!await exists(this.root)) {
      return [];
    }

    const skills: DiscoveredSkill[] = [];
    for (const [directoryName, type] of await vscode.workspace.fs.readDirectory(this.root)) {
      if ((type & vscode.FileType.Directory) === 0) {
        continue;
      }
      const entryUri = vscode.Uri.joinPath(this.root, directoryName, ENTRY_FILE);
      let entry: LibraryEntry;
      try {
        entry = parseLibraryEntry(JSON.parse(await readText(entryUri)));
      } catch (error) {
        if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
          continue;
        }
        throw new Error(`Could not read saved skill "${directoryName}": ${errorMessage(error)}`);
      }

      const directory = vscode.Uri.joinPath(this.root, directoryName, entry.name);
      const source: LocalSkillSource = {
        kind: 'local',
        id: `library:${entry.id}`,
        label: `Local library · ${entry.sourceLabel}`,
        uri: directory
      };
      skills.push({
        id: source.id,
        source,
        name: entry.name,
        description: entry.description
      });
    }
    return skills;
  }

  private async save(
    originalSource: LocalSkillSource | GitHubSkillSource,
    metadata: SkillMetadata,
    files: SkillFiles
  ): Promise<DiscoveredSkill> {
    if (!files.files.has('SKILL.md')) {
      throw new Error('Cannot save a skill without SKILL.md.');
    }
    if (files.files.has(ENTRY_FILE)) {
      throw new Error(`The skill contains the reserved library metadata file "${ENTRY_FILE}".`);
    }
    const id = createHash('sha256').update(originalSource.id).digest('hex');
    const destination = vscode.Uri.joinPath(this.root, id);
    const entry: LibraryEntry = {
      id,
      ...metadata,
      sourceLabel: originalSource.label
    };

    await vscode.workspace.fs.createDirectory(this.root);
    if (await exists(destination)) {
      const existing = (await this.getSkills()).find(skill => skill.id === `library:${id}`);
      if (!existing) {
        throw new Error(`A saved-library entry for "${metadata.name}" exists but could not be loaded.`);
      }
      return existing;
    }

    const stage = vscode.Uri.joinPath(this.root, `.stage-${randomUUID()}`);
    await vscode.workspace.fs.createDirectory(stage);
    try {
      const contentDirectory = vscode.Uri.joinPath(stage, metadata.name);
      await writeSkillFiles(contentDirectory, files);
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(stage, ENTRY_FILE),
        new TextEncoder().encode(JSON.stringify(entry, null, 2))
      );
      await vscode.workspace.fs.rename(stage, destination);
    } catch (error) {
      await deleteIfExists(stage);
      throw error;
    }

    const source: LocalSkillSource = {
      kind: 'local',
      id: `library:${id}`,
      label: `Local library · ${originalSource.label}`,
      uri: vscode.Uri.joinPath(destination, metadata.name)
    };
    return { id: source.id, source, ...metadata };
  }
}

async function readDirectoryFiles(root: vscode.Uri): Promise<SkillFiles> {
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();

  async function visit(directory: vscode.Uri, prefix: string): Promise<void> {
    for (const [name, type] of await vscode.workspace.fs.readDirectory(directory)) {
      const relativePath = prefix ? `${prefix}/${name}` : name;
      validateRelativePath(relativePath);
      const uri = vscode.Uri.joinPath(directory, name);
      if ((type & vscode.FileType.SymbolicLink) !== 0) {
        throw new Error(`Skill contains a symbolic link ("${relativePath}").`);
      }
      if ((type & vscode.FileType.Directory) !== 0) {
        directories.add(relativePath);
        await visit(uri, relativePath);
      } else if ((type & vscode.FileType.File) !== 0) {
        files.set(relativePath, await vscode.workspace.fs.readFile(uri));
      }
    }
  }

  await visit(root, '');
  return { files, directories: [...directories] };
}

async function writeSkillFiles(root: vscode.Uri, files: SkillFiles): Promise<void> {
  await vscode.workspace.fs.createDirectory(root);
  for (const directory of files.directories) {
    validateRelativePath(directory);
    await vscode.workspace.fs.createDirectory(joinRelative(root, directory));
  }
  for (const [relativePath, content] of files.files) {
    validateRelativePath(relativePath);
    const destination = joinRelative(root, relativePath);
    const parentPath = destination.path.slice(0, destination.path.lastIndexOf('/'));
    await vscode.workspace.fs.createDirectory(destination.with({ path: parentPath }));
    await vscode.workspace.fs.writeFile(destination, content);
  }
}

function parseLibraryEntry(value: unknown): LibraryEntry {
  if (
    typeof value !== 'object'
    || value === null
    || !('id' in value) || typeof value.id !== 'string'
    || !('name' in value) || typeof value.name !== 'string'
    || !('description' in value) || typeof value.description !== 'string'
    || !('sourceLabel' in value) || typeof value.sourceLabel !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.id)
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name)
  ) {
    throw new Error('Invalid saved skill metadata.');
  }
  return value as LibraryEntry;
}

async function readText(uri: vscode.Uri): Promise<string> {
  return new TextDecoder('utf-8', { fatal: true }).decode(await vscode.workspace.fs.readFile(uri));
}

function joinRelative(root: vscode.Uri, relativePath: string): vscode.Uri {
  return vscode.Uri.joinPath(root, ...relativePath.split('/'));
}

function validateRelativePath(relativePath: string): void {
  if (
    !relativePath
    || relativePath.startsWith('/')
    || relativePath.split('/').some(segment =>
      !segment || segment === '.' || segment === '..' || segment.includes('\\')
    )
  ) {
    throw new Error(`Skill contains an unsafe path: "${relativePath}".`);
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
      return false;
    }
    throw error;
  }
}

async function deleteIfExists(uri: vscode.Uri): Promise<void> {
  if (await exists(uri)) {
    await vscode.workspace.fs.delete(uri, { recursive: true });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
