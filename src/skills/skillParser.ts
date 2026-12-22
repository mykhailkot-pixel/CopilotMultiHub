import * as path from 'node:path';
import { SkillMetadata } from './types';

export interface ParsedSkill {
  readonly metadata?: SkillMetadata;
  readonly error?: string;
}

export function parseSkillMarkdown(markdown: string, directoryName: string): ParsedSkill {
  const normalized = markdown.replace(/^\uFEFF/, '');
  const firstLineEnd = normalized.indexOf('\n');
  if (firstLineEnd < 0 || normalized.slice(0, firstLineEnd).trim() !== '---') {
    return { error: 'SKILL.md must start with YAML frontmatter.' };
  }

  const closingDelimiter = normalized.indexOf('\n---', firstLineEnd + 1);
  if (closingDelimiter < 0) {
    return { error: 'YAML frontmatter has no closing --- delimiter.' };
  }

  const frontmatter = normalized.slice(firstLineEnd + 1, closingDelimiter);
  const fields = new Map<string, string>();
  const lines = frontmatter.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      continue;
    }

    const field = /^([a-zA-Z][\w-]*):(?:\s*(.*))?$/.exec(line);
    if (!field) {
      if (/^\s/.test(line)) {
        continue;
      }
      return { error: `Invalid frontmatter near line ${index + 2}.` };
    }

    const [, key, rawValue = ''] = field;
    if (fields.has(key)) {
      return { error: `Frontmatter contains duplicate "${key}" fields.` };
    }

    const blockIndicator = /^(?:[|>])(?:[+-]?\d*)?\s*(?:#.*)?$/.test(rawValue);
    if (blockIndicator) {
      const blockLines: string[] = [];
      while (index + 1 < lines.length && (/^\s/.test(lines[index + 1]) || !lines[index + 1].trim())) {
        index += 1;
        const content = lines[index].match(/^\s{1,}(.*)$/)?.[1] ?? '';
        blockLines.push(content);
      }
      fields.set(key, rawValue.startsWith('>')
        ? blockLines.join(' ').trim()
        : blockLines.join('\n').trim());
      continue;
    }

    const scalar = parseScalar(stripYamlComment(rawValue));
    if (scalar === undefined) {
      return { error: `Frontmatter field "${key}" has invalid quoting.` };
    }
    fields.set(key, scalar);
  }

  const name = fields.get('name')?.trim();
  const description = fields.get('description')?.trim();
  if (!name) {
    return { error: 'Frontmatter is missing a non-empty "name".' };
  }
  if (!description) {
    return { error: 'Frontmatter is missing a non-empty "description".' };
  }
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    return { error: 'Skill name must be lowercase letters, numbers, and single hyphens (max 64 characters).' };
  }
  if (description.length > 1024) {
    return { error: 'Skill description must be 1024 characters or fewer.' };
  }
  if (name !== path.basename(directoryName)) {
    return { error: `Frontmatter name "${name}" must match folder name "${path.basename(directoryName)}".` };
  }

  return { metadata: { name, description } };
}

function parseScalar(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === 'string' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      return undefined;
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed.replace(/\s+#.*$/, '').trim();
}

function stripYamlComment(value: string): string {
  let quote: "'" | '"' | undefined;
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote === '"' && character === '\\' && !escaped) {
      escaped = true;
      continue;
    }
    if (quote && character === quote && !escaped) {
      if (quote === "'" && value[index + 1] === "'") {
        index += 1;
        continue;
      }
      quote = undefined;
    } else if (!quote && (character === "'" || character === '"')) {
      quote = character;
    } else if (!quote && character === '#' && (index === 0 || /\s/.test(value[index - 1]))) {
      return value.slice(0, index).trimEnd();
    }
    escaped = false;
  }
  return value;
}
