import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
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
    const selected = this.installed.skillCatalog().find((item) => item.name === name);
    if (selected) {
      const owner = this.installed.get(selected.plugin);
      if (
        !owner ||
        !lstatSync(selected.location).isFile() ||
        realpathSync(selected.location) !== selected.location ||
        selected.location !== path.join(owner.root, "skills", selected.name, "SKILL.md")
      )
        throw new Error("Unsafe installed skill path");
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
      .map((root) => {
        if (
          !lstatSync(root).isDirectory() ||
          realpathSync(root) !== path.join(realpathSync(worktreePath), path.basename(root))
        )
          return {
            skills: [],
            diagnostics: [
              {
                severity: "error" as const,
                component: "skills" as const,
                code: "invalid-skills-location",
                message: "The project skills root must be a regular directory",
              },
            ],
          };
        const result = this.loader.discoverSkills(root);
        // The general plugin loader allows links contained in the plugin.
        // Untrusted worktrees may never alias a different file as a skill.
        const canonicalRoot = realpathSync(root);
        result.skills = result.skills.filter((skill) => {
          if (skill.skillPath === path.join(canonicalRoot, "skills", skill.name, "SKILL.md"))
            return true;
          result.diagnostics.push({
            severity: "error",
            component: "skills",
            code: "invalid-skill-location",
            message: "Project skills must use their declared SKILL.md file",
          });
          return false;
        });
        return result;
      });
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
