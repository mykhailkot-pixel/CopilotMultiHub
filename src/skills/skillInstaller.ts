import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { GitHubSkillSourceService } from './githubSkillSource';
import { parseSkillMarkdown } from './skillParser';
import {
  DiscoveredSkill,
  InstalledSkill,
  LocalSkillSource,
  SkillFiles,
  SkillInstallationMarker,
  SkillTarget
} from './types';

const MARKER_NAME = '.copilot-skill-manager.json';
const INSTALLATION_OWNER = 'copilot-account-switcher';

export class SkillInstaller {
  constructor(private readonly github: GitHubSkillSourceService) {}

  async listInstalled(target: SkillTarget): Promise<InstalledSkill[]> {
    if (!await exists(target.directory)) {
      return [];
    }

    const entries = await vscode.workspace.fs.readDirectory(target.directory);
    const installed: InstalledSkill[] = [];
    for (const [folderName, type] of entries) {
      if ((type & vscode.FileType.Directory) === 0 || !isValidSkillName(folderName)) {
        continue;
      }
      const directory = vscode.Uri.joinPath(target.directory, folderName);
      const marker = await this.readMarker(directory);
      let metadata = { name: folderName, description: 'Installed skill; metadata unavailable.' };
      try {
        const markdown = new TextDecoder('utf-8', { fatal: true }).decode(
          await vscode.workspace.fs.readFile(vscode.Uri.joinPath(directory, 'SKILL.md'))
        );
        metadata = parseSkillMarkdown(markdown, folderName).metadata ?? metadata;
      } catch (error) {
        if (!(error instanceof vscode.FileSystemError && error.code === 'FileNotFound')) {
          throw error;
        }
      }

      const actualHash = marker ? await hashInstalledDirectory(directory) : undefined;
      installed.push({
        ...metadata,
        directory,
        managerOwned: marker !== undefined,
        modified: marker !== undefined && actualHash !== marker.contentHash,
        sourceId: marker?.sourceId
      });
    }
    return installed;
  }

  async install(skill: DiscoveredSkill, target: SkillTarget): Promise<void> {
    ensureValidName(skill.name);
    const destination = skillDirectory(target, skill.name);
    if (await exists(destination)) {
      throw new Error(`A skill named "${skill.name}" already exists in ${target.label}. It was not overwritten.`);
    }

    await vscode.workspace.fs.createDirectory(target.directory);
    const files = await this.readSourceFiles(skill);
    await this.writeStagedInstallation(skill, target, destination, files);
  }

  async update(
    skill: DiscoveredSkill,
    target: SkillTarget,
    allowModified: boolean
  ): Promise<void> {
    ensureValidName(skill.name);
    const destination = skillDirectory(target, skill.name);
    const marker = await this.readMarker(destination);
    if (!marker) {
      throw new Error(`"${skill.name}" is not managed by this Skill Manager, so it cannot be updated here.`);
    }
    if (marker.sourceId !== skill.id) {
      throw new Error(`The original source for "${skill.name}" is not the selected catalog entry.`);
    }
    const modified = await hashInstalledDirectory(destination) !== marker.contentHash;
    if (modified && !allowModified) {
      throw new Error(`"${skill.name}" has local changes. Confirm replacement before updating it.`);
    }

    const files = await this.readSourceFiles(skill);
    const stage = await this.writeStagedDirectory(target, skill, files);
    const backup = vscode.Uri.joinPath(target.directory, `.skill-manager-backup-${randomUUID()}`);
    try {
      await vscode.workspace.fs.rename(destination, backup);
    } catch (error) {
      await deleteIfExists(stage);
      throw error;
    }
    try {
      await vscode.workspace.fs.rename(stage, destination);
    } catch (error) {
      try {
        await vscode.workspace.fs.rename(backup, destination);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], `Update failed and the previous "${skill.name}" installation could not be restored from its backup.`);
      }
      await deleteIfExists(stage);
      throw error;
    }
    try {
      await vscode.workspace.fs.delete(backup, { recursive: true });
    } catch (error) {
      throw new Error(`"${skill.name}" was updated, but its backup could not be removed: ${errorMessage(error)}`);
    }
  }

  async remove(target: SkillTarget, name: string): Promise<void> {
    ensureValidName(name);
    const directory = skillDirectory(target, name);
    const marker = await this.readMarker(directory);
    if (!marker) {
      throw new Error(`"${name}" is not a Skill Manager installation. No files were removed.`);
    }
    await vscode.workspace.fs.delete(directory, { recursive: true, useTrash: true });
  }

  private async readSourceFiles(skill: DiscoveredSkill): Promise<SkillFiles> {
    if (skill.source.kind === 'github') {
      return this.github.downloadSkill(skill.source);
    }
    return readLocalDirectory(skill.source);
  }

  private async writeStagedInstallation(
    skill: DiscoveredSkill,
    target: SkillTarget,
    destination: vscode.Uri,
    files: SkillFiles
  ): Promise<void> {
    const stage = await this.writeStagedDirectory(target, skill, files);
    try {
      await vscode.workspace.fs.rename(stage, destination);
    } catch (error) {
      await deleteIfExists(stage);
      throw error;
    }
  }

  private async writeStagedDirectory(
    target: SkillTarget,
    skill: DiscoveredSkill,
    files: SkillFiles
  ): Promise<vscode.Uri> {
    if (files.files.has(MARKER_NAME)) {
      throw new Error(`The source already contains the reserved Skill Manager metadata file "${MARKER_NAME}".`);
    }
    await vscode.workspace.fs.createDirectory(target.directory);
    const stage = vscode.Uri.joinPath(target.directory, `.skill-manager-stage-${randomUUID()}`);
    await vscode.workspace.fs.createDirectory(stage);
    try {
      for (const directory of files.directories) {
        validateRelativePath(directory);
        await vscode.workspace.fs.createDirectory(joinRelative(stage, directory));
      }
      for (const [relativePath, content] of files.files) {
        validateRelativePath(relativePath);
        const destination = joinRelative(stage, relativePath);
        const parent = destination.with({ path: destination.path.slice(0, destination.path.lastIndexOf('/')) });
        await vscode.workspace.fs.createDirectory(parent);
        await vscode.workspace.fs.writeFile(destination, content);
      }

      const marker: SkillInstallationMarker = {
        manager: INSTALLATION_OWNER,
        sourceId: skill.id,
        sourceLocation: skill.source.kind === 'github'
          ? skill.source.repositoryUrl
          : skill.source.uri.toString(),
        contentHash: hashFiles(files.files, files.directories)
      };
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(stage, MARKER_NAME),
        new TextEncoder().encode(JSON.stringify(marker, null, 2))
      );
      return stage;
    } catch (error) {
      await deleteIfExists(stage);
      throw error;
    }
  }

  private async readMarker(directory: vscode.Uri): Promise<SkillInstallationMarker | undefined> {
    try {
      const directoryStat = await vscode.workspace.fs.stat(directory);
      if ((directoryStat.type & vscode.FileType.SymbolicLink) !== 0) {
        throw new Error('Refusing to manage a skill directory that is a symbolic link.');
      }
      const contents = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(directory, MARKER_NAME));
      const value: unknown = JSON.parse(new TextDecoder().decode(contents));
      if (
        typeof value === 'object'
        && value !== null
        && 'manager' in value
        && value.manager === INSTALLATION_OWNER
        && 'sourceId' in value
        && typeof value.sourceId === 'string'
        && 'sourceLocation' in value
        && typeof value.sourceLocation === 'string'
        && 'contentHash' in value
        && typeof value.contentHash === 'string'
      ) {
        return value as SkillInstallationMarker;
      }
      return undefined;
    } catch (error) {
      if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
        return undefined;
      }
      if (error instanceof SyntaxError) {
        return undefined;
      }
      throw error;
    }
  }
}

async function readLocalDirectory(source: LocalSkillSource): Promise<SkillFiles> {
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();

  async function visit(directory: vscode.Uri, prefix: string): Promise<void> {
    const entries = await vscode.workspace.fs.readDirectory(directory);
    for (const [name, type] of entries) {
      const relativePath = prefix ? `${prefix}/${name}` : name;
      validateRelativePath(relativePath);
      const uri = vscode.Uri.joinPath(directory, name);
      if ((type & vscode.FileType.SymbolicLink) !== 0) {
        throw new Error(`Skill contains a symbolic link ("${relativePath}"). Import it without links for safety.`);
      }
      if ((type & vscode.FileType.Directory) !== 0) {
        directories.add(relativePath);
        await visit(uri, relativePath);
      } else if ((type & vscode.FileType.File) !== 0) {
        files.set(relativePath, await vscode.workspace.fs.readFile(uri));
      }
    }
  }

  await visit(source.uri, '');
  if (!files.has('SKILL.md')) {
    throw new Error('Skill source no longer contains SKILL.md.');
  }
  return { files, directories: [...directories] };
}

async function hashInstalledDirectory(directory: vscode.Uri): Promise<string> {
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();

  async function visit(current: vscode.Uri, prefix: string): Promise<void> {
    for (const [name, type] of await vscode.workspace.fs.readDirectory(current)) {
      if (!prefix && name === MARKER_NAME) {
        continue;
      }
      const relativePath = prefix ? `${prefix}/${name}` : name;
      const uri = vscode.Uri.joinPath(current, name);
      if ((type & vscode.FileType.SymbolicLink) !== 0) {
        throw new Error(`Installed skill contains a symbolic link at "${relativePath}".`);
      }
      if ((type & vscode.FileType.Directory) !== 0) {
        directories.add(relativePath);
        await visit(uri, relativePath);
      } else if ((type & vscode.FileType.File) !== 0) {
        files.set(relativePath, await vscode.workspace.fs.readFile(uri));
      }
    }
  }
  await visit(directory, '');
  return hashFiles(files, [...directories]);
}

function hashFiles(files: ReadonlyMap<string, Uint8Array>, directories: readonly string[] = []): string {
  const hash = createHash('sha256');
  for (const directory of [...directories].sort((left, right) => left.localeCompare(right))) {
    hash.update('directory\0');
    hash.update(directory);
    hash.update('\0');
  }
  for (const [filePath, content] of [...files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    hash.update('file\0');
    hash.update(filePath);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function skillDirectory(target: SkillTarget, name: string): vscode.Uri {
  ensureValidName(name);
  const destination = vscode.Uri.joinPath(target.directory, name);
  if (destination.path !== `${target.directory.path.replace(/\/+$/, '')}/${name}`) {
    throw new Error('Skill path resolves outside the selected installation directory.');
  }
  return destination;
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
    throw new Error(`Skill contains an unsafe relative path: "${relativePath}".`);
  }
}

function ensureValidName(name: string): void {
  if (!isValidSkillName(name)) {
    throw new Error(`Invalid skill folder name "${name}".`);
  }
}

function isValidSkillName(name: string): boolean {
  return name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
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
