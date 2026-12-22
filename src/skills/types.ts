import * as vscode from 'vscode';

export type SkillTargetId = string;

export interface SkillMetadata {
  readonly name: string;
  readonly description: string;
}

export interface LocalSkillSource {
  readonly kind: 'local';
  readonly id: string;
  readonly label: string;
  readonly uri: vscode.Uri;
}

export interface GitHubSkillSource {
  readonly kind: 'github';
  readonly id: string;
  readonly label: string;
  readonly name: string;
  readonly description: string;
  readonly owner: string;
  readonly repository: string;
  readonly ref: string;
  readonly directory: string;
  readonly repositoryUrl: string;
}

export type SkillSource = LocalSkillSource | GitHubSkillSource;

export interface SkillCatalogInput {
  readonly kind: 'local' | 'github';
  readonly location: string;
}

export interface DiscoveredSkill extends SkillMetadata {
  readonly id: string;
  readonly source: SkillSource;
}

export interface SkillTarget {
  readonly id: SkillTargetId;
  readonly label: string;
  readonly directory: vscode.Uri;
  readonly scope: 'workspace' | 'global';
}

export interface InstalledSkill {
  readonly name: string;
  readonly description: string;
  readonly directory: vscode.Uri;
  readonly managerOwned: boolean;
  readonly modified: boolean;
  readonly sourceId?: string;
}

export interface SkillCard {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly sourceLabel: string;
  readonly installed: boolean;
  readonly managed: boolean;
  readonly modified: boolean;
  readonly canInstall: boolean;
  readonly canUpdate: boolean;
  readonly canRemove: boolean;
}

export interface SkillManagerSnapshot {
  readonly skills: readonly SkillCard[];
  readonly targets: readonly { readonly id: string; readonly label: string }[];
  readonly selectedTarget: string;
  readonly warnings: readonly string[];
}

export interface SkillFiles {
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly directories: readonly string[];
}

export interface SkillInstallationMarker {
  readonly manager: 'copilot-account-switcher';
  readonly sourceId: string;
  readonly sourceLocation: string;
  readonly contentHash: string;
}
