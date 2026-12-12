import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join } from 'node:path'
import { dataRoot } from './task-store.js'

const PATH_LIMIT = 4096
const writes = new Map()

function serialize(root, operation) {
  const previous = writes.get(root) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  writes.set(root, current)
  return current.finally(() => {
    if (writes.get(root) === current) writes.delete(root)
  })
}

function validProjectRoot(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= PATH_LIMIT &&
    !value.includes('\0') && isAbsolute(value)
}

// The branch tab remembers a Git project root when its Tasks are deleted, so
// its object list does not depend on a Task record still existing.
export function createProjectStore(baseDir = dataRoot) {
  const path = join(baseDir, 'projects.json')

  async function read() {
    try {
      const value = JSON.parse(await readFile(path, 'utf8'))
      if (!Array.isArray(value)) return []
      return [...new Set(value.filter(validProjectRoot))]
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return []
      throw error
    }
  }

  async function remember(projectRoot) {
    if (!validProjectRoot(projectRoot)) throw new TypeError('A project root must be an absolute path')
    return serialize(path, async () => {
      const projects = await read()
      if (projects.includes(projectRoot)) return projects
      const next = [projectRoot, ...projects]
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const temporary = `${path}.${randomUUID()}.tmp`
      let handle
      try {
        handle = await open(temporary, 'wx', 0o600)
        await handle.writeFile(`${JSON.stringify(next, null, 2)}\n`, 'utf8')
        await handle.sync()
        await handle.close()
        handle = undefined
        await rename(temporary, path)
      } catch (error) {
        await handle?.close().catch(() => {})
        await rm(temporary, { force: true }).catch(() => {})
        throw error
      }
      return next
    })
  }

  return { read, remember, path }
}

const store = createProjectStore()
export const listProjects = store.read
export const rememberProject = store.remember
