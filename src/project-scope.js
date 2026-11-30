// The directory a role currently works in. Knowledge reads use it when no Task
// ties the role to a project, and the Session header is the fallback when no
// working-directory service is mounted.
export function routerDirectory(ctx, agent) {
  try {
    const directory = ctx?.workingDirectory?.get?.(agent?.session)
    if (typeof directory === 'string' && directory) return directory
  } catch {
    // Fall through to the Session header when no working-directory service is mounted.
  }
  const header = agent?.session?.header?.cwd
  return typeof header === 'string' && header ? header : undefined
}
