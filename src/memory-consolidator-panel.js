import { isAbsolute } from 'node:path'
import { readJsonBody } from './board.js'
import {
  MEMORY_CONSOLIDATION_INTERVALS, MEMORY_CONSOLIDATION_MODES, normalizeMemoryConsolidationConfig,
} from './memory-consolidator.js'
import {
  MAX_FIELD_LENGTH, MAX_KNOWLEDGE_ENTRIES, MAX_KNOWLEDGE_TEXT, MAX_PROJECT_SKILLS, MAX_SKILL_DESCRIPTION,
} from './memory-store.js'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const BODY_LIMIT = 16 * 1024

function fail(res, status, message) {
  res.writeHead(status, JSON_HEADERS).end(JSON.stringify({ error: message }))
}

function projectRootOf(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !isAbsolute(value)) {
    throw new TypeError('A memory consolidation request requires an absolute project root')
  }
  return value
}

export function createMemoryConsolidatorHandler(connection, consolidator) {
  return async (req, res) => {
    const admission = connection.admit(req)
    if ('rejection' in admission || admission.peer.principal.kind !== 'owner') {
      res.writeHead(admission.rejection ?? 403, { 'cache-control': 'no-store' }).end()
      return
    }
    const params = new URL(req.url ?? '/', 'http://localhost').searchParams
    const provided = params.get('projectRoot')
    if (req.method === 'GET') {
      try {
        const overview = await consolidator.overview()
        const project = provided === null ? undefined : await consolidator.status(projectRootOf(provided))
        res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
          settings: overview.settings,
          projects: overview.projects,
          running: overview.running,
          log: overview.log,
          limits: {
            autoIntervalDays: MEMORY_CONSOLIDATION_INTERVALS,
            modes: MEMORY_CONSOLIDATION_MODES,
            budgets: {
              knowledgeEntries: MAX_KNOWLEDGE_ENTRIES,
              knowledgeText: MAX_KNOWLEDGE_TEXT,
              fieldLength: MAX_FIELD_LENGTH,
              projectSkills: MAX_PROJECT_SKILLS,
              skillDescription: MAX_SKILL_DESCRIPTION,
            },
          },
          ...(project ? { project } : {}),
        }))
      } catch (error) {
        fail(res, error instanceof TypeError ? 400 : 409, error instanceof Error ? error.message : String(error))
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
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      fail(res, 400, 'A memory consolidation action is required')
      return
    }
    if (body.action === 'run') {
      if (Object.keys(body).some(key => key !== 'action' && key !== 'projectRoot')) {
        fail(res, 400, 'Unknown memory consolidation action')
        return
      }
      try {
        const projectRoot = projectRootOf(body.projectRoot)
        const result = await consolidator.start(projectRoot, { trigger: 'manual' })
        res.writeHead(202, JSON_HEADERS).end(JSON.stringify({
          started: result.started,
          running: result.running,
          project: await consolidator.status(projectRoot),
        }))
      } catch (error) {
        fail(res, error instanceof TypeError ? 400 : 409, error instanceof Error ? error.message : String(error))
      }
      return
    }
    if (body.action !== undefined) {
      fail(res, 400, 'Unknown memory consolidation action')
      return
    }
    try {
      const config = normalizeMemoryConsolidationConfig(body)
      const saved = await consolidator.saveConfig(config)
      res.writeHead(200, JSON_HEADERS).end(JSON.stringify({
        settings: { mode: saved.mode, autoIntervalDays: saved.autoIntervalDays },
        projects: saved.projects,
      }))
    } catch (error) {
      fail(res, error instanceof TypeError ? 400 : 409, error instanceof Error ? error.message : String(error))
    }
  }
}
