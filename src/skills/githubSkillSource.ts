import * as path from 'node:path';
import { GitHubSkillSource, SkillFiles } from './types';
import { parseSkillMarkdown } from './skillParser';

const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const MAX_TREE_ENTRIES = 10_000;
const MAX_SKILL_FILES = 1_000;
const MAX_SKILL_BYTES = 50 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_CONCURRENT_DOWNLOADS = 8;

interface GitHubTreeEntry {
  readonly path: string;
  readonly type: string;
  readonly mode: string;
}

interface GitHubRepository {
  readonly default_branch: string;
}

interface GitHubTree {
  readonly truncated: boolean;
  readonly tree: readonly GitHubTreeEntry[];
}

export interface ParsedGitHubLocation {
  readonly owner: string;
  readonly repository: string;
  readonly ref?: string;
  readonly directory: string;
  readonly repositoryUrl: string;
}

export function parseGitHubLocation(input: string): ParsedGitHubLocation {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Enter a valid public GitHub repository or directory URL.');
  }

  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com') {
    throw new Error('GitHub imports must use an https://github.com URL.');
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length < 2) {
    throw new Error('GitHub URL must include an owner and repository.');
  }
  const [owner, rawRepository, route, branch, ...directoryParts] = segments;
  const repository = rawRepository.replace(/\.git$/i, '');
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repository)) {
    throw new Error('GitHub URL has an invalid owner or repository name.');
  }

  if (!route && !branch) {
    return {
      owner,
      repository,
      directory: '',
      repositoryUrl: `https://github.com/${owner}/${repository}`
    };
  }

  if (route !== 'tree' || !branch || !['', ...directoryParts].every(part => part !== '.' && part !== '..')) {
    throw new Error('Use a repository URL or a directory URL in the form /owner/repo/tree/branch/path.');
  }

  return {
    owner,
    repository,
    ref: branch,
    directory: directoryParts.join('/'),
    repositoryUrl: `https://github.com/${owner}/${repository}`
  };
}

export class GitHubSkillSourceService {
  async discover(input: string): Promise<GitHubSkillSource[]> {
    const location = parseGitHubLocation(input);
    const repositoryUrl = `${GITHUB_API}/repos/${encodeURIComponent(location.owner)}/${encodeURIComponent(location.repository)}`;
    const repository = await fetchJson<GitHubRepository>(repositoryUrl);
    const ref = location.ref ?? repository.default_branch;
    const tree = await fetchJson<GitHubTree>(
      `${repositoryUrl}/git/trees/${encodeURIComponent(ref)}?recursive=1`
    );

    if (tree.truncated || tree.tree.length > MAX_TREE_ENTRIES) {
      throw new Error('This repository tree is too large to scan. Import an individual skill directory instead.');
    }

    const prefix = location.directory ? `${location.directory.replace(/\/+$/, '')}/` : '';
    const skillDirectories = new Set<string>();
    const skillMarkdownPath = `${prefix}SKILL.md`;
    for (const entry of tree.tree) {
      if (entry.type === 'blob' && entry.mode === '100644' && entry.path === skillMarkdownPath) {
        skillDirectories.add(location.directory);
      } else if (
        entry.type === 'blob'
        && entry.mode === '100644'
        && entry.path.endsWith('/SKILL.md')
        && entry.path.startsWith(prefix)
      ) {
        const directory = path.posix.dirname(entry.path);
        skillDirectories.add(directory === '.' ? '' : directory);
      }
    }

    if (!skillDirectories.size) {
      throw new Error('No valid Agent Skills (folders containing SKILL.md) were found at this GitHub URL.');
    }

    const results: GitHubSkillSource[] = [];
    for (const directory of skillDirectories) {
      const skillPath = directory ? `${directory}/SKILL.md` : 'SKILL.md';
      const skillUrl = rawFileUrl(location.owner, location.repository, ref, skillPath);
      const markdown = await fetchText(skillUrl);
      const folderName = directory ? path.posix.basename(directory) : location.repository;
      const parsed = parseSkillMarkdown(markdown, folderName);
      if (!parsed.metadata) {
        continue;
      }

      const id = githubSourceId(location.owner, location.repository, ref, directory);
      results.push({
        kind: 'github',
        id,
        label: `${location.owner}/${location.repository}${directory ? `/${directory}` : ''}`,
        name: parsed.metadata.name,
        description: parsed.metadata.description,
        owner: location.owner,
        repository: location.repository,
        ref,
        directory,
        repositoryUrl: location.repositoryUrl
      });
    }

    if (!results.length) {
      throw new Error('Skills were found, but none had valid name and description metadata.');
    }
    return results;
  }

  async readSkillMarkdown(source: GitHubSkillSource): Promise<string> {
    return fetchText(rawFileUrl(
      source.owner,
      source.repository,
      source.ref,
      source.directory ? `${source.directory}/SKILL.md` : 'SKILL.md'
    ));
  }

  async downloadSkill(source: GitHubSkillSource): Promise<SkillFiles> {
    const repositoryUrl = `${GITHUB_API}/repos/${encodeURIComponent(source.owner)}/${encodeURIComponent(source.repository)}`;
    const tree = await fetchJson<GitHubTree>(
      `${repositoryUrl}/git/trees/${encodeURIComponent(source.ref)}?recursive=1`
    );
    if (tree.truncated || tree.tree.length > MAX_TREE_ENTRIES) {
      throw new Error('This repository tree is too large to import safely.');
    }

    const prefix = source.directory ? `${source.directory.replace(/\/+$/, '')}/` : '';
    const entries = tree.tree.filter(entry =>
      entry.type === 'blob'
      && (entry.mode === '100644' || entry.mode === '100755')
      && entry.path.startsWith(prefix)
      && !entry.path.split('/').some(segment => segment === '.' || segment === '..')
    );
    const skillMarkdownPath = `${prefix}SKILL.md`;
    const skillEntries = entries;

    if (!skillEntries.some(entry => entry.path === skillMarkdownPath)) {
      throw new Error('SKILL.md no longer exists at this source. Refresh the catalog and try again.');
    }
    if (skillEntries.length > MAX_SKILL_FILES) {
      throw new Error(`This skill has more than ${MAX_SKILL_FILES} files and cannot be imported.`);
    }

    const files = new Map<string, Uint8Array>();
    let totalBytes = 0;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(MAX_CONCURRENT_DOWNLOADS, skillEntries.length) }, async () => {
      while (cursor < skillEntries.length) {
        const entry = skillEntries[cursor++];
        const relativePath = source.directory
          ? entry.path.slice(source.directory.length + 1)
          : entry.path;
        validateRelativeFilePath(relativePath);
        const content = await fetchBytes(rawFileUrl(
          source.owner,
          source.repository,
          source.ref,
          entry.path
        ));
        if (content.byteLength > MAX_FILE_BYTES) {
          throw new Error(`File "${relativePath}" exceeds the 10 MB import limit.`);
        }
        totalBytes += content.byteLength;
        if (totalBytes > MAX_SKILL_BYTES) {
          throw new Error('Skill import exceeds the 50 MB size limit.');
        }
        files.set(relativePath, content);
      }
    });
    await Promise.all(workers);

    const directories = new Set<string>();
    for (const relativePath of files.keys()) {
      let parent = path.posix.dirname(relativePath);
      while (parent !== '.' && parent !== '/') {
        directories.add(parent);
        parent = path.posix.dirname(parent);
      }
    }

    return { files, directories: [...directories] };
  }
}

export function githubSourceId(owner: string, repository: string, ref: string, directory: string): string {
  return `github:${owner}/${repository}@${ref}:${directory}`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': 'copilot-account-switcher'
    },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    throw new Error(await githubError(response, 'GitHub API request failed'));
  }
  return response.json() as Promise<T>;
}

async function fetchText(url: string): Promise<string> {
  const bytes = await fetchBytes(url);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'copilot-account-switcher' },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    throw new Error(await githubError(response, 'GitHub file download failed'));
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function githubError(response: Response, fallback: string): Promise<string> {
  let message = fallback;
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string') {
      message = body.message;
    }
  } catch {
    message = fallback;
  }
  if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
    const reset = response.headers.get('x-ratelimit-reset');
    const resetTime = reset ? new Date(Number(reset) * 1000).toLocaleTimeString() : 'later';
    return `GitHub API rate limit reached. Try again after ${resetTime}.`;
  }
  return `${message} (HTTP ${response.status}).`;
}

function rawFileUrl(owner: string, repository: string, ref: string, filePath: string): string {
  const encodedRef = ref.split('/').map(encodeURIComponent).join('/');
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/${encodedRef}/${encodedPath}`;
}

function validateRelativeFilePath(relativePath: string): void {
  const segments = relativePath.split('/');
  if (
    !relativePath
    || relativePath.startsWith('/')
    || segments.some(segment => segment === '..' || segment === '.' || segment.includes('\\'))
  ) {
    throw new Error('GitHub skill contains an unsafe file path.');
  }
}
