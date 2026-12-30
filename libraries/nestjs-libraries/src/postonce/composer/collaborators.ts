/** The names in a collaborators box, as the person typed them: with or without @, separated by commas, spaces or lines. Each name once, without @. */
export function collaboratorNames(typed: unknown): string[] {
  if (typeof typed !== 'string') return [];
  const names = typed
    .split(/[\s,;，、]+/)
    .map((name) => name.replace(/^[@＠]+/, '').toLowerCase())
    .filter(Boolean);
  return [...new Set(names)];
}

/** What is wrong with a name as `collaboratorNames` gives it, in words for the person; null when nothing is. Whether the account exists only Instagram knows. */
export function collaboratorProblem(name: string, ownUsername: string): string | null {
  if (!/^[a-z0-9._]+$/.test(name)) return `"${name}" is not an Instagram username. Write the name only, for example @grove.friends.`;
  if (name === ownUsername.toLowerCase()) return `@${name} is your own account. Name only the other people.`;
  return null;
}
