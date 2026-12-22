import { SkillInstaller } from './skillInstaller';
import { SkillLibrary } from './skillLibrary';
import { SkillRegistry } from './skillRegistry';
import { DiscoveredSkill, SkillCard, SkillManagerSnapshot } from './types';

export class SkillManager {
  constructor(
    private readonly registry: SkillRegistry,
    private readonly installer: SkillInstaller,
    private readonly library: SkillLibrary
  ) {}

  async getSnapshot(targetId?: string): Promise<SkillManagerSnapshot> {
    const target = this.registry.getTarget(targetId);
    const [discovery, librarySkills, installed] = await Promise.all([
      this.registry.discover(),
      this.library.getSkills(),
      this.installer.listInstalled(target)
    ]);

    const cards: SkillCard[] = [];
    const discoveredNames = new Set<string>();
    const warnings = [...discovery.warnings];
    for (const skill of [...librarySkills, ...discovery.skills]) {
      if (discoveredNames.has(skill.name)) {
        warnings.push(`Multiple sources provide "${skill.name}". The first catalog source is shown.`);
        continue;
      }
      discoveredNames.add(skill.name);
      const current = installed.find(item => item.name === skill.name);
      const managed = current?.managerOwned ?? false;
      const sourceMatches = current?.sourceId === skill.id;
      cards.push({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        sourceLabel: skill.source.label,
        installed: current !== undefined,
        managed,
        modified: current?.modified ?? false,
        canInstall: current === undefined,
        canUpdate: managed && sourceMatches,
        canRemove: managed
      });
    }

    for (const current of installed) {
      if (discoveredNames.has(current.name)) {
        continue;
      }
      cards.push({
        id: `installed:${current.name}`,
        name: current.name,
        description: current.description,
        sourceLabel: current.managerOwned ? 'Managed installation · source unavailable' : 'Existing installation',
        installed: true,
        managed: current.managerOwned,
        modified: current.modified,
        canInstall: false,
        canUpdate: false,
        canRemove: current.managerOwned
      });
    }

    return {
      skills: cards.sort((left, right) => left.name.localeCompare(right.name)),
      targets: this.registry.getTargets().map(({ id, label }) => ({ id, label })),
      selectedTarget: target.id,
      warnings
    };
  }

  async install(skillId: string, targetId: string): Promise<void> {
    const skill = await this.findSkill(skillId);
    const target = this.registry.getTarget(targetId);
    await this.installer.install(skill, target);
  }

  async update(skillId: string, targetId: string, allowModified: boolean): Promise<void> {
    const skill = await this.findSkill(skillId);
    await this.installer.update(skill, this.registry.getTarget(targetId), allowModified);
  }

  async remove(skillName: string, targetId: string): Promise<void> {
    await this.installer.remove(this.registry.getTarget(targetId), skillName);
  }

  private async findSkill(skillId: string): Promise<DiscoveredSkill> {
    const [librarySkills, result] = await Promise.all([
      this.library.getSkills(),
      this.registry.discover()
    ]);
    const skill = [...librarySkills, ...result.skills].find(candidate => candidate.id === skillId);
    if (!skill) {
      throw new Error('That skill source is no longer available. Refresh the catalog and try again.');
    }
    return skill;
  }
}
