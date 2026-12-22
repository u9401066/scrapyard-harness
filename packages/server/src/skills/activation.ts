// SPDX-License-Identifier: Apache-2.0
export function activatedSkillText(skill: { name: string; source: string; instructions: string }) {
  return `<activated-skill name="${skill.name}" source="${skill.source}">\n${skill.instructions}\n</activated-skill>`;
}
