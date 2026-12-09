import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type AgentPluginDiagnostic,
  AgentPluginLoader,
  type AgentPluginRegistry,
  type LoadedSkill,
} from "@scrapyard/plugins";

export type SkillCatalogEntry = {
  name: string;
  description: string;
  source: string;
  location: string;
};

export class SkillRuntime {
  constructor(
    private readonly installed: AgentPluginRegistry,
    private readonly loader = new AgentPluginLoader(),
  ) {}

  catalog(worktreePath?: string): SkillCatalogEntry[] {
    const installed = this.installed.skillCatalog().map((skill) => ({
      name: skill.name,
      description: skill.description,
      source: skill.plugin,
      location: `agent-plugin://${skill.plugin}/skills/${skill.name}`,
    }));
    if (!worktreePath) {
      return deduplicate(installed);
    }
    const project = this.projectSkills(worktreePath).map((skill) => ({
      name: skill.name,
      description: skill.description,
      source: "project",
      location: skill.skillPath,
    }));
    return deduplicate([...project, ...installed]);
  }

  activate(
    name: string,
    worktreePath?: string,
  ): {
    name: string;
    description: string;
    source: string;
    instructions: string;
  } {
    if (worktreePath) {
      const project = this.projectSkills(worktreePath).find((skill) => skill.name === name);
      if (project) {
        return {
          name: project.name,
          description: project.description,
          source: "project",
          instructions: readSkillBody(project.skillPath),
        };
      }
    }
    const skill = this.installed.activateSkill(name);
    return {
      name: skill.name,
      description: skill.description,
      source: skill.plugin,
      instructions: skill.instructions,
    };
  }

  diagnostics(worktreePath: string): AgentPluginDiagnostic[] {
    return this.discoverProject(worktreePath).flatMap((result) => result.diagnostics);
  }

  private projectSkills(worktreePath: string): LoadedSkill[] {
    return this.discoverProject(worktreePath).flatMap((result) => result.skills);
  }

  private discoverProject(
    worktreePath: string,
  ): { skills: LoadedSkill[]; diagnostics: AgentPluginDiagnostic[] }[] {
    return [path.join(worktreePath, ".agents"), path.join(worktreePath, ".scrapyard")]
      .filter(existsSync)
      .map((root) => this.loader.discoverSkills(root));
  }
}

function deduplicate(entries: SkillCatalogEntry[]): SkillCatalogEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.name)) {
      return false;
    }
    seen.add(entry.name);
    return true;
  });
}

function readSkillBody(skillPath: string): string {
  return readFileSync(skillPath, "utf8")
    .replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, "")
    .trim();
}
