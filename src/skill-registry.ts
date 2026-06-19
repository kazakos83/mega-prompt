import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

// A skill is a folder with at least a SKILL.md. Optional subfolders: scripts/
// (executable code), references/ (static knowledge), assets/ (binary
// resources). Skills are auto-discovered: the orchestrator scans skills/ at
// boot and registers everything it finds. New folder, restart, available.

export interface Skill {
  id: string; // folder name
  folder: string;
  description: string; // first non-heading line of SKILL.md
  hasScripts: boolean;
  hasReferences: boolean;
}

const SKILLS_DIR = "skills";

function firstDescriptionLine(md: string): string {
  for (const line of md.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    return t.replace(/^[-*]\s*/, "");
  }
  return "";
}

export function discoverSkills(): Skill[] {
  if (!existsSync(SKILLS_DIR)) return [];
  const skills: Skill[] = [];
  for (const name of readdirSync(SKILLS_DIR)) {
    const folder = join(SKILLS_DIR, name);
    try {
      if (!statSync(folder).isDirectory()) continue;
    } catch {
      continue;
    }
    const skillMd = join(folder, "SKILL.md");
    if (!existsSync(skillMd)) continue;
    skills.push({
      id: name,
      folder,
      description: firstDescriptionLine(readFileSync(skillMd, "utf8")),
      hasScripts: existsSync(join(folder, "scripts")),
      hasReferences: existsSync(join(folder, "references")),
    });
  }
  return skills;
}

// A compact catalogue an agent can be told about in its system context.
export function skillCatalogue(): string {
  const skills = discoverSkills();
  if (skills.length === 0) return "No skills installed.";
  return skills.map((s) => `- ${s.id}: ${s.description}`).join("\n");
}
