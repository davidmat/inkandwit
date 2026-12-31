/**
 * Milestone 17 (decision 326): the Agent Skill for the Library connector (`skills/library`) is
 * valid under the Agent Skills specification, names every tool the connector has, and names no
 * tool it does not have, so a tool added, renamed or removed here fails until the skill follows.
 */
import { describe, expect, it } from "vitest";
import skill from "../../../skills/library/SKILL.md?raw";
import { READ_TOOLS, WRITE_TOOLS } from "../src/server";

function frontmatter(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match?.[1]) throw new Error("SKILL.md has no frontmatter");
  const fields: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const field = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (field?.[1]) fields[field[1]] = field[2] ?? "";
  }
  return fields;
}

describe("the Library skill", () => {
  it("follows the Agent Skills specification", () => {
    const { name, description } = frontmatter(skill);
    // The name matches the folder: lowercase letters, digits and single hyphens, up to 64.
    expect(name).toBe("library");
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(description?.length).toBeGreaterThan(50);
    expect(description?.length).toBeLessThanOrEqual(1024);
    expect(skill.split("\n").length).toBeLessThan(500);
  });

  it("names every tool of the connector, and only those", () => {
    const tools = new Set<string>([...READ_TOOLS, ...WRITE_TOOLS]);
    for (const tool of tools) expect(skill, `${tool} is not in the skill`).toContain(`\`${tool}\``);
    const named = [
      ...skill.matchAll(/`([a-z]+(?:_[a-z]+)+|search|save|tag|highlight|annotate|subscribe)`/g),
    ].map((m) => m[1] as string);
    for (const name of named) expect(tools, `${name} is not a tool`).toContain(name);
  });

  it("tells the assistant it can only read and add", () => {
    expect(skill).toMatch(/reads and adds only/);
    expect(skill).toMatch(/never archive, mark as read, unsubscribe, dismiss or delete/);
  });
});
