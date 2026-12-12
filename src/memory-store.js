import { createHash, randomUUID } from 'node:crypto'
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const VERSION = 1

export const MAX_FIELD_LENGTH = 4_000
export const MAX_SKILL_DESCRIPTION = 500
export const MAX_KNOWLEDGE_TEXT = 2_000
export const MAX_KNOWLEDGE_ENTRIES = 200
export const MAX_PROJECT_SKILLS = 10
export const KNOWLEDGE_QUERY_LIMIT = 20

export const GLOBAL_FIELDS = Object.freeze(['userProfile'])
export const PROJECT_FIELDS = Object.freeze(['responsibilities', 'positioning'])
export const SKILL_FIELDS = Object.freeze(['sharedSkills', 'projectSkills'])
export const MEMORY_FIELDS = Object.freeze([...GLOBAL_FIELDS, ...PROJECT_FIELDS, ...SKILL_FIELDS])

export const SKILL_NAMES = Object.freeze({
  global: 'superagent-shared-memory',
  project: 'superagent-project-memory',
})

// Skills memory writes carry this author in their frontmatter. The catalog
// guard reads it from the skill files instead of keeping a separate name list.
export const SKILL_AUTHOR = 'memory'

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const KNOWLEDGE_ID = /^[a-z0-9-]{1,64}$/
const writes = new Map()
// Archive usage is read after every worker turn, so keep the total from the
// first scan and update it from our own writes instead of re-walking the tree.
const archiveTotals = new Map()

function serialize(key, operation) {
  const previous = writes.get(key) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(operation)
  writes.set(key, current)
  return current.finally(() => {
    if (writes.get(key) === current) writes.delete(key)
  })
}

function emptyGlobal() {
  return Object.fromEntries(GLOBAL_FIELDS.map(field => [field, '']))
}

function emptyProject(projectRoot) {
  return { projectRoot, ...Object.fromEntries(PROJECT_FIELDS.map(field => [field, ''])) }
}

// MAX_FIELD_LENGTH is a prompt budget, not a write gate: an over-budget memory
// field or skill body is saved instead of failing the whole extraction. Callers
// that must enforce a hard cap pass one explicitly.
function fieldValue(value, field, limit) {
  if (value === undefined) return ''
  if (typeof value !== 'string') throw new TypeError(`Memory field "${field}" must be a string`)
  const text = value.trim()
  if (limit !== undefined && text.length > limit) {
    throw new TypeError(`Memory field "${field}" must contain at most ${limit} characters`)
  }
  return text
}

function projectRootOf(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !isAbsolute(value)) {
    throw new TypeError('Project memory requires an absolute project root')
  }
  return resolve(value)
}

function documentFrom(doc, fields, label) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.version !== VERSION) {
    throw new Error(`Invalid or unsupported ${label} memory`)
  }
  return Object.fromEntries(fields.map(field => [field, fieldValue(doc[field], field)]))
}

async function readDocument(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    if (error instanceof SyntaxError) throw new Error('Invalid memory storage JSON')
    throw error
  }
}

async function writeDocument(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  await handle.close()
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

async function writeTextAtomic(path, text) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(text, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  await handle.close()
  try {
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

function knowledgeText(value) {
  if (typeof value !== 'string') throw new TypeError('Knowledge text must be a string')
  const text = value.trim().replaceAll(/\s+/g, ' ')
  if (!text) throw new TypeError('Knowledge text cannot be empty')
  if (text.length > MAX_KNOWLEDGE_TEXT) {
    throw new TypeError(`Knowledge text must contain at most ${MAX_KNOWLEDGE_TEXT} characters`)
  }
  return text
}

function knowledgeId(value) {
  if (typeof value !== 'string' || !KNOWLEDGE_ID.test(value)) {
    throw new TypeError('Knowledge entry requires a valid id')
  }
  return value
}

function knowledgeEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('Invalid knowledge entry')
  }
  return {
    id: knowledgeId(entry.id),
    text: knowledgeText(entry.text),
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date(0).toISOString(),
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString(),
  }
}

function knowledgeFrom(doc, projectRoot) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.version !== VERSION) {
    throw new Error('Invalid or unsupported knowledge base')
  }
  if (projectRoot !== undefined && doc.projectRoot !== projectRoot) {
    throw new Error('Stored project knowledge belongs to a different project root')
  }
  if (!Array.isArray(doc.entries)) throw new Error('Invalid knowledge base entries')
  return doc.entries.map(knowledgeEntry)
}

function knowledgeRef(value) {
  if (typeof value !== 'string') throw new TypeError('Knowledge entry requires a valid id')
  const match = /^(global|project):(.+)$/.exec(value)
  if (match) return { scope: match[1], id: knowledgeId(match[2]) }
  return { id: knowledgeId(value) }
}

const KNOWLEDGE_SNIPPET_CONTEXT = 120
const KNOWLEDGE_TERM = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+|[a-z0-9]+/g
const LATIN_TERM = /^[a-z0-9]+$/

// Latin words stay whole; a Chinese run becomes overlapping bigrams so a
// multi-word query can match entries keyword by keyword. Single Chinese
// characters are only used alone so common function words cannot match
// everything in a multi-keyword query.
function knowledgeTerms(text) {
  const terms = new Set()
  const characters = new Set()
  for (const [run] of text.toLowerCase().matchAll(KNOWLEDGE_TERM)) {
    if (LATIN_TERM.test(run)) {
      terms.add(run)
    } else if (run.length === 1) {
      terms.add(run)
      characters.add(run)
    } else {
      for (let index = 0; index < run.length - 1; index += 1) terms.add(run.slice(index, index + 2))
    }
  }
  if (terms.size > 1) {
    const withoutCharacters = [...terms].filter(term => !characters.has(term))
    if (withoutCharacters.length > 0) return withoutCharacters
  }
  return [...terms]
}

function knowledgeTermIndex(text, term, substring = false) {
  const lower = text.toLowerCase()
  if (!LATIN_TERM.test(term)) return lower.indexOf(term)
  const match = new RegExp(`(^|[^a-z0-9])${term}(?![a-z0-9])`).exec(lower)
  if (match) return match.index + match[1].length
  return substring ? lower.indexOf(term) : -1
}

function knowledgeSnippet(text, term, substring = false) {
  const limit = KNOWLEDGE_SNIPPET_CONTEXT * 2
  if (!term) return text.length > limit ? `${text.slice(0, limit)}…` : text
  const index = knowledgeTermIndex(text, term, substring)
  if (index < 0) return text
  const start = Math.max(0, index - KNOWLEDGE_SNIPPET_CONTEXT)
  const end = Math.min(text.length, index + term.length + KNOWLEDGE_SNIPPET_CONTEXT)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

function nextKnowledgeId(entries) {
  const highest = entries.reduce((max, entry) => {
    const numeric = /^\d+$/.test(entry.id) ? Number(entry.id) : 0
    return Math.max(max, numeric)
  }, 0)
  return String(highest + 1)
}

export function isSkillName(value) {
  return typeof value === 'string' && SKILL_NAME.test(value)
}

function skillNameOf(scope, name = SKILL_NAMES[scope]) {
  if (scope !== 'global' && scope !== 'project') throw new TypeError('Skill scope is required')
  if (!isSkillName(name)) throw new TypeError('Invalid memory skill name')
  return name
}

function frontmatterValue(value) {
  let text = value.trim()
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      text = JSON.parse(text)
    } catch {
      return undefined
    }
  }
  return typeof text === 'string' && text ? text : undefined
}

function parseSkillDocument(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!match) return undefined
  const line = /^description:\s*(.*)$/m.exec(match[1])
  if (!line) return undefined
  const description = frontmatterValue(line[1])
  if (description === undefined) return undefined
  const authorLine = /^author:\s*(.*)$/m.exec(match[1])
  const author = authorLine === null ? undefined : frontmatterValue(authorLine[1])
  return { description, content: match[2].trim(), ...(author === undefined ? {} : { author }) }
}

function skillDocument(name, description, content) {
  return `---\nname: ${name}\nauthor: ${SKILL_AUTHOR}\ndescription: ${JSON.stringify(description)}\n---\n\n${content.trim()}\n`
}

// Project skills live in the project checkout so later workers can read them,
// but they are host-maintained data and must not dirty the checkout that report
// tasks and local merges require to stay clean. Git's local exclude list is the
// place for that; `.gitignore` itself would be a tracked change.
async function excludeProjectSkill(projectRoot, name) {
  const line = `.dsh/skills/${name}/`
  const gitDirectory = join(projectRoot, '.git')
  let gitDirectoryInfo
  try {
    gitDirectoryInfo = await stat(gitDirectory)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (!gitDirectoryInfo.isDirectory()) return
  const exclude = join(gitDirectory, 'info', 'exclude')
  let current
  try {
    current = await readFile(exclude, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    current = ''
  }
  if (current.split(/\r?\n/).includes(line)) return
  await mkdir(dirname(exclude), { recursive: true, mode: 0o700 })
  const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : ''
  await appendFile(exclude, `${prefix}${line}\n`, 'utf8')
}

function archivePath(root, source) {
  if (!source || typeof source.sessionId !== 'string' || !source.sessionId ||
      !Number.isSafeInteger(source.seq) || source.seq < 0) {
    throw new TypeError('Raw memory archive requires a Session id and a non-negative event sequence')
  }
  const key = createHash('sha256').update(`${source.sessionId}\0${source.seq}`).digest('hex')
  return join(root, 'task', 'archive', `${key}.json`)
}

function sessionRecordName(sessionId) {
  return `${createHash('sha256').update(sessionId).digest('hex')}.md`
}

function sessionRecordPath(root, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.includes('\0')) {
    throw new TypeError('A worker session record requires a Session id')
  }
  return join(root, 'task', 'archive', 'sessions', sessionRecordName(sessionId))
}

export function createMemoryStore(directory = join(homedir(), '.dsh', 'superagent-lite'), options = {}) {
  const root = resolve(directory)
  const memoryRoot = join(root, 'memory')
  const agentsHome = options.agentsHome ?? (process.env.DSH_AGENTS_HOME || join(homedir(), '.agents'))
  const globalSkillRoot = options.globalSkillRoot ?? join(agentsHome, 'skills')

  function projectPath(projectRoot) {
    return join(memoryRoot, 'projects', `${createHash('sha256').update(projectRoot).digest('hex')}.json`)
  }

  function knowledgePath(projectRoot) {
    if (projectRoot === undefined) return join(memoryRoot, 'knowledge.json')
    return join(memoryRoot, 'knowledge', `${createHash('sha256').update(projectRoot).digest('hex')}.json`)
  }

  function knowledgeRoot(scope, projectRoot) {
    if (scope === 'global') return undefined
    if (scope !== 'project') throw new TypeError('Knowledge scope must be global or project')
    if (typeof projectRoot !== 'string' || !projectRoot || projectRoot.includes('\0') ||
        !isAbsolute(projectRoot)) {
      throw new TypeError('Project knowledge requires an absolute project root')
    }
    return resolve(projectRoot)
  }

  function skillRoot(scope, projectRoot) {
    if (scope === 'global') return globalSkillRoot
    if (scope !== 'project') throw new TypeError('Skill scope is required')
    return join(projectRootOf(projectRoot), '.dsh', 'skills')
  }

  function skillPath(scope, projectRoot, name = skillNameOf(scope)) {
    return join(skillRoot(scope, projectRoot), skillNameOf(scope, name), 'SKILL.md')
  }

  async function readGlobal() {
    const doc = await readDocument(join(memoryRoot, 'global.json'))
    return doc === undefined ? emptyGlobal() : documentFrom(doc, GLOBAL_FIELDS, 'global')
  }

  async function readProject(projectRoot) {
    const resolved = projectRootOf(projectRoot)
    const doc = await readDocument(projectPath(resolved))
    if (doc === undefined) return emptyProject(resolved)
    if (doc.projectRoot !== undefined && doc.projectRoot !== resolved) {
      throw new Error('Stored project memory belongs to a different project root')
    }
    return { projectRoot: resolved, ...documentFrom(doc, PROJECT_FIELDS, 'project') }
  }

  async function readMemory(projectRoot) {
    return { global: await readGlobal(), project: await readProject(projectRoot) }
  }

  function changesOf(changes, fields, label) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      throw new TypeError(`A ${label} memory update is required`)
    }
    const update = {}
    for (const [field, value] of Object.entries(changes)) {
      if (!fields.includes(field)) throw new TypeError(`Unknown ${label} memory field "${field}"`)
      update[field] = fieldValue(value, field)
    }
    return update
  }

  function differs(current, update, fields) {
    return fields.some(field => Object.hasOwn(update, field) && update[field] !== current[field])
  }

  async function writeGlobal(changes) {
    const update = changesOf(changes, GLOBAL_FIELDS, 'global')
    return serialize(join(memoryRoot, 'global.json'), async () => {
      const current = await readGlobal()
      if (!differs(current, update, GLOBAL_FIELDS)) return current
      const next = { ...current, ...update }
      await writeDocument(join(memoryRoot, 'global.json'), { version: VERSION, ...next })
      return next
    })
  }

  async function writeProject(projectRoot, changes) {
    const resolved = projectRootOf(projectRoot)
    const update = changesOf(changes, PROJECT_FIELDS, 'project')
    return serialize(projectPath(resolved), async () => {
      const current = await readProject(resolved)
      if (!differs(current, update, PROJECT_FIELDS)) return current
      const next = { ...current, ...update }
      await writeDocument(projectPath(resolved), { version: VERSION, ...next })
      return next
    })
  }

  async function writeMemory(projectRoot, { global: globalChanges = {}, project: projectChanges = {} }) {
    return {
      global: await writeGlobal(globalChanges),
      project: await writeProject(projectRoot, projectChanges),
    }
  }

  async function deleteMemoryField(scope, projectRoot, field) {
    if (scope === 'global') return writeGlobal({ [field]: '' })
    if (scope === 'project') return writeProject(projectRoot, { [field]: '' })
    throw new TypeError('Memory scope must be global or project')
  }

  async function readKnowledgeFile(projectRoot) {
    const doc = await readDocument(knowledgePath(projectRoot))
    return doc === undefined ? [] : knowledgeFrom(doc, projectRoot)
  }

  async function readKnowledge() {
    return readKnowledgeFile(undefined)
  }

  async function readProjectKnowledge(projectRoot) {
    return readKnowledgeFile(knowledgeRoot('project', projectRoot))
  }

  async function readKnowledgeBases(projectRoot) {
    const resolved = projectRoot === undefined ? undefined : knowledgeRoot('project', projectRoot)
    const [global, project] = await Promise.all([
      readKnowledgeFile(undefined),
      resolved === undefined ? [] : readKnowledgeFile(resolved),
    ])
    return { global, project }
  }

  async function mutateKnowledge(scope, projectRoot, change) {
    const resolved = knowledgeRoot(scope, projectRoot)
    const path = knowledgePath(resolved)
    return serialize(path, async () => {
      const doc = await readDocument(path)
      const entries = doc === undefined ? [] : knowledgeFrom(doc, resolved)
      const result = change(entries)
      if (result.changed) {
        await writeDocument(path, resolved === undefined
          ? { version: VERSION, entries: result.entries }
          : { version: VERSION, projectRoot: resolved, entries: result.entries })
      }
      return result.value
    })
  }

  function knowledgeIdInScope(id, scope) {
    const ref = knowledgeRef(id)
    if (ref.scope !== undefined && ref.scope !== scope) {
      throw new Error(`Knowledge entry "${id}" belongs to the ${ref.scope} knowledge base`)
    }
    return ref.id
  }

  async function addKnowledge(value, { scope = 'global', projectRoot } = {}) {
    const text = knowledgeText(value)
    return mutateKnowledge(scope, projectRoot, entries => {
      const existing = entries.find(entry => entry.text === text)
      if (existing) return { changed: false, entries, value: { entry: existing, duplicate: true } }
      if (entries.length >= MAX_KNOWLEDGE_ENTRIES) {
        const label = scope === 'project' ? 'Project knowledge' : 'Global knowledge'
        throw new RangeError(`${label} is limited to ${MAX_KNOWLEDGE_ENTRIES} entries`)
      }
      const now = new Date().toISOString()
      const entry = { id: nextKnowledgeId(entries), text, createdAt: now, updatedAt: now }
      return { changed: true, entries: [entry, ...entries], value: { entry, duplicate: false } }
    })
  }

  async function updateKnowledge(id, value, { scope = 'global', projectRoot } = {}) {
    const entryId = knowledgeIdInScope(id, scope)
    const text = knowledgeText(value)
    return mutateKnowledge(scope, projectRoot, entries => {
      const index = entries.findIndex(entry => entry.id === entryId)
      if (index < 0) throw new Error(`Knowledge entry "${entryId}" was not found`)
      if (entries.some(entry => entry.id !== entryId && entry.text === text)) {
        throw new Error('An identical knowledge entry already exists')
      }
      if (entries[index].text === text) return { changed: false, entries, value: entries[index] }
      const entry = { ...entries[index], text, updatedAt: new Date().toISOString() }
      const next = [...entries]
      next[index] = entry
      return { changed: true, entries: next, value: entry }
    })
  }

  async function deleteKnowledge(id, { scope = 'global', projectRoot } = {}) {
    const entryId = knowledgeIdInScope(id, scope)
    return mutateKnowledge(scope, projectRoot, entries => {
      const index = entries.findIndex(entry => entry.id === entryId)
      if (index < 0) throw new Error(`Knowledge entry "${entryId}" was not found`)
      const entry = entries[index]
      return { changed: true, entries: entries.filter(candidate => candidate.id !== entryId), value: entry }
    })
  }

  async function searchKnowledge(query = '', limit = 10, { projectRoot } = {}) {
    if (typeof query !== 'string') throw new TypeError('Knowledge query must be a string')
    if (query.length > 500) throw new TypeError('Knowledge query must contain at most 500 characters')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > KNOWLEDGE_QUERY_LIMIT) {
      throw new TypeError(`Knowledge query limit must be an integer from 1 to ${KNOWLEDGE_QUERY_LIMIT}`)
    }
    const terms = knowledgeTerms(query)
    // A lone keyword keeps the old substring behavior, including English
    // compounds; multi-keyword queries match whole words to avoid noise.
    const substring = terms.length === 1
    const { global, project } = await readKnowledgeBases(projectRoot)
    return [...global.map(entry => ({ ...entry, scope: 'global' })),
      ...project.map(entry => ({ ...entry, scope: 'project' }))]
      .map(entry => ({ entry, matched: terms.filter(term => knowledgeTermIndex(entry.text, term, substring) >= 0) }))
      .filter(result => terms.length === 0 || result.matched.length > 0)
      .sort((a, b) => b.matched.length - a.matched.length ||
        b.entry.updatedAt.localeCompare(a.entry.updatedAt))
      .slice(0, limit)
      .map(({ entry, matched }) => ({ ...entry, snippet: knowledgeSnippet(entry.text, matched[0], substring) }))
  }

  async function getKnowledge(ids, { projectRoot } = {}) {
    if (!Array.isArray(ids) || ids.length === 0) throw new TypeError('Knowledge entry ids are required')
    const refs = ids.map(knowledgeRef)
    const { global, project } = await readKnowledgeBases(projectRoot)
    const entries = {
      global: new Map(global.map(entry => [entry.id, entry])),
      project: new Map(project.map(entry => [entry.id, entry])),
    }
    return refs.map(ref => {
      if (ref.scope !== undefined) {
        return { ...ref, entry: entries[ref.scope].get(ref.id) }
      }
      if (entries.global.has(ref.id)) return { id: ref.id, scope: 'global', entry: entries.global.get(ref.id) }
      if (entries.project.has(ref.id)) return { id: ref.id, scope: 'project', entry: entries.project.get(ref.id) }
      return { id: ref.id, entry: undefined }
    })
  }

  async function readSkill(scope, projectRoot, name) {
    const path = skillPath(scope, projectRoot, name)
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return undefined
      throw error
    }
    return parseSkillDocument(text)
  }

  async function listSkills(scope, projectRoot) {
    const root = skillRoot(scope, projectRoot)
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const skills = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSkillName(entry.name)) continue
      const skill = await readSkill(scope, projectRoot, entry.name)
      if (skill) skills.push({ name: entry.name, ...skill })
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name))
  }

  // A skill is memory-managed when its frontmatter names memory as the author.
  // The fixed legacy names stay managed until memory rewrites them with an
  // author, so existing installations keep working after the upgrade.
  function managedSkill(scope, skill) {
    return skill.author === SKILL_AUTHOR ||
      (skill.author === undefined && skill.name === SKILL_NAMES[scope])
  }

  async function readSkills(projectRoot) {
    return {
      global: (await listSkills('global')).filter(skill => managedSkill('global', skill)),
      project: projectRoot === undefined
        ? []
        : (await listSkills('project', projectRoot)).filter(skill => managedSkill('project', skill)),
    }
  }

  // The memory prompt repeats each skill name with its author so memory can
  // tell which catalog names it manages, including names it cannot reuse. The
  // catalog itself carries no author, so this reads every skill directory.
  async function readSkillAuthors(projectRoot) {
    const summarize = (scope, skills) => skills.map(skill => ({
      name: skill.name,
      author: managedSkill(scope, skill) ? SKILL_AUTHOR : 'none',
    }))
    return {
      global: summarize('global', await listSkills('global')),
      project: projectRoot === undefined ? [] : summarize('project', await listSkills('project', projectRoot)),
    }
  }

  // The catalog guard only trusts the author field. A legacy skill without an
  // author keeps normal catalog behavior until memory writes it again.
  async function memoryAuthoredSkillNames(projectRoot) {
    const skills = [
      ...await listSkills('global'),
      ...projectRoot === undefined ? [] : await listSkills('project', projectRoot),
    ]
    return new Set(skills.filter(skill => skill.author === SKILL_AUTHOR).map(skill => skill.name))
  }

  async function projectSkillCount(projectRoot) {
    return (await listSkills('project', projectRoot)).length
  }

  // Validates every skill before any file is written so a batch that would
  // exceed the project skill limit leaves no partial skill state. The whole
  // batch runs under one skill-root lock, so concurrent batches cannot both
  // pass the limit check.
  async function skillWritePlan(scope, resolved, entries) {
    const planned = []
    for (const entry of entries) {
      const name = skillNameOf(scope, entry?.name)
      const description = fieldValue(entry?.description, 'skillDescription', MAX_SKILL_DESCRIPTION)
      const content = fieldValue(entry?.content, 'skillContent')
      if (!description) {
        planned.push({ name, skipped: true })
        continue
      }
      const current = await readSkill(scope, resolved, name)
      if (current && current.author !== SKILL_AUTHOR &&
          !(current.author === undefined && name === SKILL_NAMES[scope])) {
        throw new Error(`Skill "${name}" already exists and is not managed by memory`)
      }
      planned.push({
        name,
        description,
        content,
        current,
        unchanged: Boolean(current && current.author === SKILL_AUTHOR &&
          current.description === description && current.content === content),
      })
    }
    if (scope === 'project') {
      const existing = await listSkills('project', resolved)
      const names = new Set(existing.map(skill => skill.name))
      const added = planned.filter(entry =>
        !entry.skipped && !entry.unchanged && entry.current === undefined && !names.has(entry.name))
      if (added.length > 0 && existing.length + added.length > MAX_PROJECT_SKILLS) {
        throw new RangeError(
          `Project skills are limited to ${MAX_PROJECT_SKILLS}; cannot create "${added[0].name}" ` +
          `(${existing.length} already saved, this update would add ${added.length}). ` +
          'Reuse an existing memory-managed project skill name with its complete updated content, ' +
          'or save the content as knowledge.',
        )
      }
    }
    return planned
  }

  async function writeSkill(scope, projectRoot, changes) {
    const description = fieldValue(changes?.description, 'skillDescription', MAX_SKILL_DESCRIPTION)
    const content = fieldValue(changes?.content, 'skillContent')
    if (!description) return undefined
    const name = skillNameOf(scope, changes?.name)
    const resolved = scope === 'project' ? projectRootOf(projectRoot) : undefined
    return serialize(skillRoot(scope, resolved), async () => {
      const [planned] = await skillWritePlan(scope, resolved, [{ name, description, content }])
      if (planned.unchanged) return planned.current
      await writeTextAtomic(skillPath(scope, resolved, name),
        skillDocument(name, planned.description, planned.content))
      if (scope === 'project') await excludeProjectSkill(resolved, name)
      return { description: planned.description, content: planned.content, author: SKILL_AUTHOR }
    })
  }

  async function writeSkills(scope, projectRoot, entries) {
    if (!Array.isArray(entries)) throw new TypeError('Skill updates must be an array')
    const resolved = scope === 'project' ? projectRootOf(projectRoot) : undefined
    return serialize(skillRoot(scope, resolved), async () => {
      const planned = await skillWritePlan(scope, resolved, entries)
      const written = []
      for (const entry of planned) {
        if (entry.skipped || entry.unchanged) continue
        await writeTextAtomic(skillPath(scope, resolved, entry.name),
          skillDocument(entry.name, entry.description, entry.content))
        if (scope === 'project') await excludeProjectSkill(resolved, entry.name)
        written.push(entry.name)
      }
      return { written }
    })
  }

  async function deleteSkill(scope, projectRoot, name) {
    const skillName = skillNameOf(scope, name)
    const resolved = scope === 'project' ? projectRootOf(projectRoot) : undefined
    const path = skillPath(scope, resolved, skillName)
    return serialize(skillRoot(scope, resolved), async () => {
      const current = await readSkill(scope, resolved, skillName)
      if (current === undefined) return false
      if (current.author !== SKILL_AUTHOR &&
          !(current.author === undefined && skillName === SKILL_NAMES[scope])) {
        throw new Error(`Skill "${skillName}" is not managed by memory`)
      }
      await rm(dirname(path), { recursive: true, force: true })
      return true
    })
  }

  const archiveRoot = join(root, 'task', 'archive')
  const sessionArchiveRoot = join(archiveRoot, 'sessions')
  const archiveKey = `archive:${root}`

  async function archiveEntries() {
    const collect = async (directory, kind, pattern) => {
      let names
      try {
        names = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (error.code === 'ENOENT') return []
        throw error
      }
      const found = []
      for (const name of names) {
        if (!name.isFile() || !pattern.test(name.name)) continue
        const path = join(directory, name.name)
        let info
        try {
          info = await stat(path)
        } catch (error) {
          if (error.code === 'ENOENT') continue
          throw error
        }
        found.push({ path, name: name.name, kind, bytes: info.size, mtimeMs: info.mtimeMs })
      }
      return found
    }
    const entries = [
      ...await collect(archiveRoot, 'turn', /^[a-f0-9]{64}\.json$/),
      ...await collect(sessionArchiveRoot, 'session', /^[a-f0-9]{64}\.md$/),
    ]
    return entries.sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name))
  }

  async function archiveUsage() {
    return serialize(archiveKey, async () => {
      let total = archiveTotals.get(root)
      if (total === undefined) {
        const entries = await archiveEntries()
        total = {
          bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
          entries: entries.length,
        }
        archiveTotals.set(root, total)
      }
      return { bytes: total.bytes, entries: total.entries }
    })
  }

  async function writeArchive(source, value) {
    const path = archivePath(root, source)
    await serialize(archiveKey, async () => {
      const total = archiveTotals.get(root)
      let previous = 0
      let existed = false
      if (total) {
        try {
          previous = (await stat(path)).size
          existed = true
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }
      await writeDocument(path, { version: VERSION, source, value })
      if (total) {
        const info = await stat(path)
        total.bytes += info.size - previous
        if (!existed) total.entries += 1
      }
    })
  }

  async function readArchive(source) {
    const doc = await readDocument(archivePath(root, source))
    if (doc === undefined) return undefined
    if (doc.version !== VERSION || doc.source?.sessionId !== source.sessionId || doc.source?.seq !== source.seq) {
      throw new Error('Invalid or unsupported raw memory archive record')
    }
    return doc.value
  }

  async function keepArchiveEntry(entry, keep, keepNames) {
    if (keep.size === 0) return false
    if (entry.kind === 'session') return keepNames.has(entry.name)
    try {
      const doc = JSON.parse(await readFile(entry.path, 'utf8'))
      return typeof doc?.source?.sessionId === 'string' && keep.has(doc.source.sessionId)
    } catch {
      return false
    }
  }

  // Oldest entries go first. A null limit clears every archive whose task is
  // not running or unfinished; a byte limit stops once the total fits.
  async function cleanArchive({ keepSessionIds = [], limitBytes = null } = {}) {
    const keep = new Set((Array.isArray(keepSessionIds) ? keepSessionIds : [])
      .filter(value => typeof value === 'string' && value !== ''))
    const keepNames = new Set([...keep].map(sessionId => sessionRecordName(sessionId)))
    const limit = limitBytes === undefined ? null : limitBytes
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) {
      throw new TypeError('Archive limit must be a non-negative byte count or null')
    }
    return serialize(archiveKey, async () => {
      const entries = await archiveEntries()
      const before = {
        bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
        entries: entries.length,
      }
      let bytes = before.bytes
      let count = before.entries
      let removedBytes = 0
      let removedEntries = 0
      for (const entry of entries) {
        if (limit !== null && bytes <= limit) break
        if (await keepArchiveEntry(entry, keep, keepNames)) continue
        try {
          await rm(entry.path, { force: true })
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
        bytes -= entry.bytes
        count -= 1
        removedBytes += entry.bytes
        removedEntries += 1
      }
      const after = { bytes: Math.max(0, bytes), entries: Math.max(0, count) }
      archiveTotals.set(root, after)
      return { before, after, removed: { bytes: removedBytes, entries: removedEntries } }
    })
  }

  // The memory role receives this path instead of the transcript so it reads the
  // conversation itself. The record is rewritten on each extraction; one worker
  // Session triggers extraction at most once.
  async function writeSessionRecord(sessionId, text) {
    if (typeof text !== 'string' || !text.trim()) throw new TypeError('A worker session record requires conversation text')
    const path = sessionRecordPath(root, sessionId)
    await serialize(archiveKey, async () => {
      const total = archiveTotals.get(root)
      let previous = 0
      let existed = false
      if (total) {
        try {
          previous = (await stat(path)).size
          existed = true
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
      }
      await writeTextAtomic(path, text)
      if (total) {
        const info = await stat(path)
        total.bytes += info.size - previous
        if (!existed) total.entries += 1
      }
    })
    return path
  }

  return {
    root,
    memoryRoot,
    readGlobal,
    readProject,
    readMemory,
    writeGlobal,
    writeProject,
    writeMemory,
    deleteMemoryField,
    readKnowledge,
    readProjectKnowledge,
    readKnowledgeBases,
    addKnowledge,
    updateKnowledge,
    deleteKnowledge,
    searchKnowledge,
    getKnowledge,
    readSkill,
    readSkills,
    readSkillAuthors,
    skillPath,
    projectSkillCount,
    memoryAuthoredSkillNames,
    writeSkill,
    writeSkills,
    deleteSkill,
    writeSessionRecord,
    sessionRecordPath: sessionId => sessionRecordPath(root, sessionId),
    archive: Object.freeze({
      write: writeArchive, read: readArchive, usage: archiveUsage, clean: cleanArchive,
    }),
  }
}

