import { readJsonBody } from './board.js'
import {
  ARCHIVE_LIMIT_TIERS, MAX_WORKERS, normalizeWorkerSettings, readWorkerSettings, saveWorkerSettings,
} from './worker-settings.js'
import { createMemoryStore } from './memory-store.js'
import { listTasks } from './task-store.js'
import { cleanArchives, enforceArchiveLimit } from './archive-cleanup.js'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const BODY_LIMIT = 16 * 1024

function fail(res, status, message) {
  res.writeHead(status, JSON_HEADERS).end(JSON.stringify({ error: message }))
}

function unavailable(catalog, selected) {
  if (!catalog || !Array.isArray(catalog.groups) || catalog.groups.length === 0) return false
  const group = catalog.groups.find(candidate => candidate?.id === selected.provider)
  if (!group) return true
  return !Array.isArray(group.models) || !group.models.some(candidate => candidate?.id === selected.model)
}

export function createSettingsPanelHandler(connection, {
  read = readWorkerSettings,
  save = saveWorkerSettings,
  catalog,
  onChange,
  archive = createMemoryStore().archive,
  tasks = listTasks,
} = {}) {
  return async (req, res) => {
    const admission = connection.admit(req)
    if ('rejection' in admission || admission.peer.principal.kind !== 'owner') {
      res.writeHead(admission.rejection ?? 403, { 'cache-control': 'no-store' }).end()
      return
    }
    const view = async () => {
      if (!catalog) return undefined
      try {
        return await catalog()
      } catch {
        return undefined
      }
    }
    if (req.method === 'GET') {
      try {
        const [settings, modelCatalog, usage] = await Promise.all([read(), view(), archive.usage()])
        res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
          settings,
          limits: {
            maxWorkers: { min: MAX_WORKERS.min, max: MAX_WORKERS.max },
            archiveLimitBytes: { tiers: ARCHIVE_LIMIT_TIERS },
          },
          archive: { usage },
          ...(modelCatalog ? { catalog: modelCatalog } : {}),
        }))
      } catch (error) {
        fail(res, 409, error instanceof Error ? error.message : String(error))
      }
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store' }).end()
      return
    }
    if (String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      res.writeHead(415, { 'cache-control': 'no-store' }).end()
      return
    }
    let body
    try {
      body = await readJsonBody(req, BODY_LIMIT)
    } catch (error) {
      fail(res, error.status ?? 400, error.message)
      return
    }
    if (body && typeof body === 'object' && !Array.isArray(body) && body.action !== undefined) {
      if (body.action !== 'clean' || Object.keys(body).length !== 1) {
        fail(res, 400, 'Unknown settings action')
        return
      }
      try {
        const result = await cleanArchives(archive, await tasks())
        res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
          archive: { usage: result.after, cleaned: result.removed },
        }))
      } catch (error) {
        fail(res, 409, error instanceof Error ? error.message : String(error))
      }
      return
    }
    let next
    let archiveResult
    try {
      next = normalizeWorkerSettings(body)
      const modelCatalog = next.workerModel ? await view() : undefined
      if (next.workerModel && unavailable(modelCatalog, next.workerModel)) {
        fail(res, 400, 'The selected worker model is not available')
        return
      }
      next = await save(next)
      archiveResult = await enforceArchiveLimit(archive, next.archiveLimitBytes, await tasks())
    } catch (error) {
      fail(res, error instanceof TypeError ? 400 : 409, error.message)
      return
    }
    try {
      await onChange?.()
    } catch (error) {
      fail(res, 409, error instanceof Error ? error.message : String(error))
      return
    }
    res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
      settings: next,
      archive: { usage: archiveResult.after, cleaned: archiveResult.removed },
    }))
  }
}
