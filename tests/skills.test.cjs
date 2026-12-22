const assert = require('node:assert/strict');
const test = require('node:test');
const { parseGitHubLocation, GitHubSkillSourceService } = require('../out/skills/githubSkillSource');
const { parseSkillMarkdown } = require('../out/skills/skillParser');

test('parses required metadata and folded descriptions', () => {
  const parsed = parseSkillMarkdown(
    '---\nname: ui-styling\ndescription: >-\n  Consistent styles for\n  application interfaces.\n---\n# Skill',
    'ui-styling'
  );
  assert.deepEqual(parsed.metadata, {
    name: 'ui-styling',
    description: 'Consistent styles for application interfaces.'
  });
});

test('allows YAML comments beside quoted scalar values', () => {
  const parsed = parseSkillMarkdown(
    '---\nname: "ui-styling" # stable identifier\ndescription: \'A style guide # for teams\' # note\n---',
    'ui-styling'
  );
  assert.deepEqual(parsed.metadata, {
    name: 'ui-styling',
    description: 'A style guide # for teams'
  });
});

test('rejects invalid metadata and folder-name mismatches', () => {
  assert.match(parseSkillMarkdown('# Missing frontmatter', 'skill').error, /frontmatter/i);
  assert.match(
    parseSkillMarkdown('---\nname: another-skill\ndescription: Example\n---', 'skill').error,
    /must match folder name/
  );
});

test('parses public repository and skill-directory URLs', () => {
  assert.deepEqual(parseGitHubLocation('https://github.com/acme/skills'), {
    owner: 'acme',
    repository: 'skills',
    directory: '',
    repositoryUrl: 'https://github.com/acme/skills'
  });
  assert.equal(
    parseGitHubLocation('https://github.com/acme/skills/tree/main/python/tool').directory,
    'python/tool'
  );
});

test('discovers a skill at the repository root', async () => {
  const originalFetch = global.fetch;
  const markdown = '---\nname: skills\ndescription: A root-level skill.\n---\n';
  global.fetch = async input => {
    const url = String(input);
    if (url.endsWith('/git/trees/main?recursive=1')) {
      return new Response(JSON.stringify({
        truncated: false,
        tree: [
          { path: 'SKILL.md', type: 'blob', mode: '100644' },
          { path: 'scripts/run.sh', type: 'blob', mode: '100755' },
          { path: 'unrelated.txt', type: 'blob', mode: '100644' }
        ]
      }));
    }
    if (url.endsWith('/repos/acme/skills')) {
      return new Response(JSON.stringify({ default_branch: 'main' }));
    }
    if (url.endsWith('/SKILL.md')) {
      return new Response(markdown);
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  try {
    const sources = await new GitHubSkillSourceService().discover('https://github.com/acme/skills');
    assert.equal(sources.length, 1);
    assert.equal(sources[0].directory, '');
    assert.equal(sources[0].name, 'skills');
  } finally {
    global.fetch = originalFetch;
  }
});

test('downloads only files in a skill directory, including executable regular files', async () => {
  const originalFetch = global.fetch;
  const responses = [];
  global.fetch = async input => {
    const url = String(input);
    if (url.endsWith('/git/trees/main?recursive=1')) {
      return new Response(JSON.stringify({
        truncated: false,
        tree: [
          { path: 'skills/demo/SKILL.md', type: 'blob', mode: '100644' },
          { path: 'skills/demo/scripts/run.sh', type: 'blob', mode: '100755' },
          { path: 'skills/demolition/README.md', type: 'blob', mode: '100644' }
        ]
      }));
    }
    responses.push(url);
    return new Response(url.endsWith('/SKILL.md') ? '---\nname: demo\ndescription: Demo\n---' : '#!/bin/sh\n');
  };

  try {
    const source = {
      kind: 'github',
      id: 'github:acme/skills@main:skills/demo',
      label: 'acme/skills/skills/demo',
      name: 'demo',
      description: 'Demo',
      owner: 'acme',
      repository: 'skills',
      ref: 'main',
      directory: 'skills/demo',
      repositoryUrl: 'https://github.com/acme/skills'
    };
    const files = await new GitHubSkillSourceService().downloadSkill(source);
    assert.deepEqual([...files.files.keys()].sort(), ['SKILL.md', 'scripts/run.sh']);
    assert.equal(responses.length, 2);
    assert.ok(files.directories.includes('scripts'));
  } finally {
    global.fetch = originalFetch;
  }
});
