import type { Skill } from './types';

/**
 * Format skills for a system prompt, in the Agent Skills XML listing (Pi
 * 1.12's `formatSkillsForPrompt`). Skills with `disableModelInvocation` are
 * left out. `fileReadTool` names the tool that loads skill files; `indirect`
 * names none, for a reader reachable only through another tool.
 */
export function formatSkillsForPrompt(
  skills: Skill[],
  fileReadTool: 'read' | 'bash' | 'indirect' = 'read',
): string {
  const visibleSkills = skills.filter((skill) => !skill.disableModelInvocation);
  if (visibleSkills.length === 0) return '';

  const lines = [
    'The following skills provide specialized instructions for specific tasks.',
    fileReadTool === 'read'
      ? "Use the read tool to load a skill's file when the task matches its description."
      : fileReadTool === 'bash'
        ? "Use bash to load a skill's file when the task matches its description."
        : "Load a skill's file when the task matches its description.",
    "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
    '',
    '<available_skills>',
  ];

  for (const skill of visibleSkills) {
    lines.push('  <skill>');
    lines.push(`    <name>${escapeXml(skill.name)}</name>`);
    lines.push(`    <description>${escapeXml(skill.description)}</description>`);
    lines.push(`    <location>${escapeXml(skill.filePath)}</location>`);
    lines.push('  </skill>');
  }

  lines.push('</available_skills>');
  return lines.join('\n');
}

/** The 0.80 name of {@link formatSkillsForPrompt}, which OpenMAIC's runtime calls. */
export function formatSkillsForSystemPrompt(skills: Skill[]): string {
  return formatSkillsForPrompt(skills, 'read');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
