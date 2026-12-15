import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const home = await mkdtemp(join(tmp, 'memory-consolidator-'))
const originalHome = process.env.HOME
const originalAgentsHome = process.env.DSH_AGENTS_HOME
process.env.HOME = home
process.env.DSH_AGENTS_HOME = join(home, 'agents')

after(async () => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  if (originalAgentsHome === undefined) delete process.env.DSH_AGENTS_HOME
  else process.env.DSH_AGENTS_HOME = originalAgentsHome
  await rm(home, { recursive: true, force: true })
})

const {
  MAX_CONSOLIDATION_LOG, MEMORY_CONSOLIDATION_INTERVALS,
  MEMORY_CONSOLIDATION_MODES, createMemoryConsolidator, defaultMemoryConsolidationState,
  findMemoryConsolidationRouter, isMemoryConsolidationAutoEnabled, isMemoryConsolidationDue,
  memoryConsolidationCandidates, memoryConsolidationOutputSchema, memoryConsolidationPrompt,
  memoryConsolidatorRole, normalizeMemoryConsolidationConfig,
  normalizeMemoryConsolidationProjectSettings, normalizeMemoryConsolidationSettings,
  readMemoryConsolidationProject, readMemoryConsolidationSettings, runMemoryConsolidation,
  saveMemoryConsolidationConfig, saveMemoryConsolidationSettings,
} = await import('../src/memory-consolidator.js')
const { createMemoryStore } = await import('../src/memory-store.js')
const { createMemoryConsolidatorHandler } = await import('../src/memory-consolidator-panel.js')
const { readMemoryConsolidationState } = await import('../src/memory-consolidator.js')
const { listTasks } = await import('../src/task-store.js')
const { occupiedSlots } = await import('../src/launch-queue.js')
const { defaultWorkerSettings, saveWorkerSettings } = await import('../src/worker-settings.js')

const PROJECT = join(home, 'project')
const NOW = Date.parse('2026-12-09T00:00:00.000Z')
const store = createMemoryStore()

function structured(overrides = {}) {
  return {
    userProfile: '',
    responsibilities: '',
    positioning: '',
    sharedSkills: [],
    projectSkills: [],
    deleteFields: [],
    deleteSkills: [],
    skipped: [],
    workflowCandidates: 'none',
    ...overrides,
  }
}

function consolidationContext(overrides = {}, { onStart } = {}) {
  const activations = []
  const ctx = {
    logger: { warn() {} },
    subagents: {
      async startActivation(spec) {
        activations.push(spec)
        await onStart?.(spec)
        return {
          childId: 'consolidator',
          result: Promise.resolve({ stopReason: 'completed', structured: structured(overrides) }),
        }
      },
    },
  }
  return { ctx, activations }
}

function routerAgent(id = 'router') {
  return {
    id,
    session: { id, header: { origin: 'root' } },
    ctx: {},
  }
}

function consolidatorContext(structuredValue, { tasks = [], parent = routerAgent() } = {}) {
  const activations = []
  const ctx = {
    logger: { warn() {} },
    agents: {
      get: id => id === parent.id ? parent : undefined,
      list: () => [parent],
    },
    agentPresets: { composedPreset: () => 'superagent-lite' },
    workingDirectory: { get: () => PROJECT },
    subagents: {
      async startActivation(spec) {
        activations.push(spec)
        return {
          childId: 'consolidator',
          result: Promise.resolve({ stopReason: 'completed', structured: structuredValue }),
        }
      },
    },
  }
  return { ctx, activations, parent, tasks }
}

async function seedProject() {
  await mkdir(PROJECT, { recursive: true })
  await store.writeGlobal({ userProfile: 'Old profile.' })
  await store.writeProject(PROJECT, { responsibilities: 'Old responsibility.', positioning: 'Old positioning.' })
  await store.writeSkill('global', PROJECT, {
    name: 'superagent-shared-memory', description: 'Shared inspection.', content: 'Inspect first.',
  })
  await store.writeSkill('project', PROJECT, {
    name: 'old-project-skill', description: 'Old workflow.', content: 'Old steps.',
  })
  await store.addKnowledge('Old global fact.')
  await store.addKnowledge('Old project fact.', { scope: 'project', projectRoot: PROJECT })
  await store.writeSessionRecord('worker-consolidate', [
    '# Worker session record', '', 'Session: worker-consolidate', '',
    '[user] Always run npm test before reporting.',
    '[assistant] Noted; the suite passed.',
    '',
  ].join('\n'))
  return [{
    id: 'a'.repeat(16),
    title: 'Change the notes',
    projectRoot: PROJECT,
    mode: 'change',
    status: 'awaiting-merge',
    workerSessionId: 'worker-consolidate',
    parentSessionId: 'router',
    updatedAt: '2026-12-08T00:00:00.000Z',
    createdAt: '2026-12-08T00:00:00.000Z',
  }]
}

test('consolidation settings are opt-in, validated and stored globally', async () => {
  assert.deepEqual(defaultMemoryConsolidationState(), {
    version: 3,
    settings: { mode: 'blacklist', autoIntervalDays: null },
    projects: {},
    log: [],
  })
  assert.deepEqual(normalizeMemoryConsolidationSettings({}), {
    mode: 'blacklist', autoIntervalDays: null,
  })
  assert.deepEqual(normalizeMemoryConsolidationSettings({ mode: 'whitelist', autoIntervalDays: 7 }), {
    mode: 'whitelist', autoIntervalDays: 7,
  })
  for (const days of MEMORY_CONSOLIDATION_INTERVALS) {
    assert.equal(normalizeMemoryConsolidationSettings({ autoIntervalDays: days }).autoIntervalDays, days)
  }
  assert.throws(() => normalizeMemoryConsolidationSettings({ mode: 'both' }), /blacklist or whitelist/)
  assert.throws(() => normalizeMemoryConsolidationSettings({ autoIntervalDays: 2 }), /autoIntervalDays/)
  assert.throws(() => normalizeMemoryConsolidationSettings({ extra: 1 }), /only mode and autoIntervalDays/)

  assert.deepEqual(normalizeMemoryConsolidationProjectSettings({ projectRoot: PROJECT }), {
    projectRoot: PROJECT, listed: false,
  })
  assert.deepEqual(normalizeMemoryConsolidationProjectSettings({
    projectRoot: PROJECT, listed: true,
  }), { projectRoot: PROJECT, listed: true })
  assert.throws(() => normalizeMemoryConsolidationProjectSettings({ projectRoot: PROJECT, autoIntervalDays: 7 }),
    /only projectRoot and listed/)
  assert.throws(() => normalizeMemoryConsolidationProjectSettings({ projectRoot: 'relative' }),
    /absolute project root/)
  assert.throws(() => normalizeMemoryConsolidationProjectSettings({ projectRoot: PROJECT, listed: 'yes' }),
    /listed/)
  assert.throws(() => normalizeMemoryConsolidationProjectSettings({ projectRoot: PROJECT, extra: 1 }),
    /only projectRoot/)
  assert.deepEqual(normalizeMemoryConsolidationConfig({
    mode: 'whitelist',
    autoIntervalDays: 3,
    projects: [{ projectRoot: PROJECT, listed: true }],
  }), {
    mode: 'whitelist',
    autoIntervalDays: 3,
    projects: [{ projectRoot: PROJECT, listed: true }],
  })
  assert.throws(() => normalizeMemoryConsolidationConfig({ projects: 'x' }), /projects must be an array/)
  assert.throws(() => normalizeMemoryConsolidationConfig({ extra: 1 }), /only mode, autoIntervalDays and projects/)

  assert.deepEqual(MEMORY_CONSOLIDATION_MODES, ['blacklist', 'whitelist'])
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'blacklist', autoIntervalDays: null,
  })
  assert.deepEqual(await saveMemoryConsolidationSettings({ mode: 'whitelist', autoIntervalDays: 7 }), {
    mode: 'whitelist', autoIntervalDays: 7,
  })
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'whitelist', autoIntervalDays: 7,
  })
  await saveMemoryConsolidationConfig({
    mode: 'blacklist',
    autoIntervalDays: 7,
    projects: [{ projectRoot: PROJECT, listed: true }],
  })
  assert.deepEqual(await readMemoryConsolidationProject(PROJECT), {
    projectRoot: PROJECT, listed: true,
  })
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'blacklist', autoIntervalDays: 7,
  })

  const path = join(home, '.dsh', 'superagent-lite', 'memory-consolidation.json')
  await writeFile(path, JSON.stringify({ version: 1, settings: { autoIntervalDays: 14 }, projects: {
    key: { projectRoot: PROJECT, lastRunAt: '2026-12-07T00:00:00.000Z', lastResult: { summary: {} } },
  } }))
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'blacklist', autoIntervalDays: 14,
  })
  const migrated = await readMemoryConsolidationProject(PROJECT)
  assert.deepEqual(migrated, {
    projectRoot: PROJECT, listed: false, lastRunAt: '2026-12-07T00:00:00.000Z',
    lastResult: { summary: {} },
  })
  const other = join(home, 'other-migrated')
  await writeFile(path, JSON.stringify({
    version: 2,
    settings: { mode: 'whitelist' },
    projects: {
      a: { projectRoot: PROJECT, autoIntervalDays: null, listed: true, lastRunAt: '2026-12-07T00:00:00.000Z' },
      b: { projectRoot: other, autoIntervalDays: 7, listed: false },
    },
    log: [{
      at: '2026-12-07T00:00:00.000Z', projectRoot: PROJECT, trigger: 'manual', event: 'started',
    }],
  }))
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'whitelist', autoIntervalDays: 7,
  })
  assert.deepEqual(await readMemoryConsolidationProject(PROJECT), {
    projectRoot: PROJECT, listed: true, lastRunAt: '2026-12-07T00:00:00.000Z',
  })
  const state = await readMemoryConsolidationState()
  assert.equal(state.version, 3)
  assert.equal(state.log.length, 1)
  await writeFile(path, '{not json')
  assert.deepEqual(await readMemoryConsolidationSettings(), {
    mode: 'blacklist', autoIntervalDays: null,
  })
  assert.equal(isMemoryConsolidationDue(undefined, null, NOW), false)
  assert.equal(isMemoryConsolidationDue(undefined, 7, NOW), true)
  assert.equal(isMemoryConsolidationDue({ lastAttemptAt: '2026-12-06T00:00:00.000Z' }, 7, NOW), false)
  assert.equal(isMemoryConsolidationDue({ lastAttemptAt: '2026-12-01T00:00:00.000Z' }, 7, NOW), true)
  assert.equal(isMemoryConsolidationDue({ lastRunAt: '2026-12-01T00:00:00.000Z' }, 3, NOW), true)
  assert.equal(isMemoryConsolidationAutoEnabled('blacklist', undefined), true)
  assert.equal(isMemoryConsolidationAutoEnabled('blacklist', { listed: true }), false)
  assert.equal(isMemoryConsolidationAutoEnabled('blacklist', { listed: false }), true)
  assert.equal(isMemoryConsolidationAutoEnabled('whitelist', undefined), false)
  assert.equal(isMemoryConsolidationAutoEnabled('whitelist', { listed: true }), true)
  assert.equal(isMemoryConsolidationAutoEnabled('whitelist', { listed: false }), false)
})

test('the Dream prompt carries the fixed phases, tool-first inputs and filtered evidence', () => {
  assert.equal(memoryConsolidatorRole.id, 'memory-consolidator')
  assert.equal(memoryConsolidatorRole.label, 'Dream')
  assert.deepEqual(memoryConsolidationOutputSchema.required, [
    'userProfile', 'responsibilities', 'positioning', 'sharedSkills', 'projectSkills',
    'deleteFields', 'deleteSkills', 'skipped', 'workflowCandidates',
  ])
  const prompt = memoryConsolidationPrompt({
    projectRoot: PROJECT,
    trigger: 'manual',
    since: '2026-11-09T00:00:00.000Z',
    candidates: [{
      id: 'a'.repeat(16), title: 'Change the notes', mode: 'change', status: 'awaiting-merge',
      updatedAt: '2026-12-08T00:00:00.000Z',
      recordPath: join(home, '.dsh', 'superagent-lite', 'task', 'archive', 'sessions', 'abc.md'),
      taskRecordPath: join(home, '.dsh', 'superagent-lite', 'tasks', `${'a'.repeat(16)}.json`),
    }],
    skills: {
      global: [{
        name: 'superagent-shared-memory', author: 'memory',
        path: join(home, '.agents', 'skills', 'superagent-shared-memory', 'SKILL.md'),
      }],
      project: [
        {
          name: 'old-project-skill', author: 'memory',
          path: join(PROJECT, '.dsh', 'skills', 'old-project-skill', 'SKILL.md'),
        },
        {
          name: 'manual-skill', author: 'none',
          path: join(PROJECT, '.dsh', 'skills', 'manual-skill', 'SKILL.md'),
        },
      ],
    },
    health: { memoryFields: 3, globalKnowledge: 1, projectKnowledge: 1, globalSkills: 1, projectSkills: 2 },
    projectSkillCount: 2,
    globalMemoryPath: join(home, '.dsh', 'superagent-lite', 'memory', 'global.json'),
    projectMemoryPath: join(home, '.dsh', 'superagent-lite', 'memory', 'projects', 'digest.json'),
    sessionArchiveRoot: join(home, '.dsh', 'superagent-lite', 'task', 'archive', 'sessions'),
  })
  assert.match(prompt, /^Periodically merge, correct and prune the saved memory, skills and knowledge of one project against its archived task records/m)
  assert.match(prompt, /You own cross-task consolidation for one project; you do not change project files, task records, or task state/)
  assert.match(prompt, /^## Tools$/m)
  assert.match(prompt, /Add, correct or delete knowledge with knowledge_write and an explicit scope/)
  for (const phase of [
    'Phase 0 — Locate the data', 'Phase 1 — Read the existing memory', 'Phase 2 — Collect candidates',
    'Phase 3 — Verify against the original records', 'Phase 4 — Merge, correct and delete',
    'Phase 5 — Compress and validate', 'Phase 6 — Keep reusable workflows as skills',
  ]) {
    assert.match(prompt, new RegExp(`^## ${phase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'))
  }
  for (const section of ['## Output', '## Inputs']) {
    assert.match(prompt, new RegExp(`^${section}$`, 'm'))
  }
  assert.match(prompt, /The plugin already collected the skill names, the saved-memory paths and the candidate tasks/)
  assert.match(prompt, /Do not scan unrelated archives/)
  assert.match(prompt, /session record .*sessions\/abc\.md/)
  assert.match(prompt, /task record .*tasks\/a{16}\.json/)
  assert.doesNotMatch(prompt, /Always run npm test before reporting\./)
  assert.match(prompt, /Global memory JSON: .*memory\/global\.json/)
  assert.match(prompt, /Project memory JSON: .*memory\/projects\/digest\.json/)
  assert.doesNotMatch(prompt, /Prefers terse replies/)
  assert.doesNotMatch(prompt, /A global fact\./)
  assert.doesNotMatch(prompt, /A project fact\./)
  assert.match(prompt, /Neither knowledge base is injected/)
  assert.match(prompt, /knowledge_get with a global:<id> or project:<id> reference/)
  assert.doesNotMatch(prompt, /#global:<id>|#project:<id>/)
  assert.match(prompt, /Add, correct or delete knowledge with knowledge_write/)
  assert.match(prompt, /Session archive: .*task\/archive\/sessions/)
  assert.match(prompt, /- superagent-shared-memory \(author: memory; SKILL\.md: .*superagent-shared-memory\/SKILL\.md\)/)
  assert.match(prompt, /- old-project-skill \(author: memory; SKILL\.md: .*old-project-skill\/SKILL\.md\)/)
  assert.match(prompt, /- manual-skill \(author: none; SKILL\.md: .*manual-skill\/SKILL\.md\)/)
  assert.match(prompt, /2 of at most 10 project skills/)
  assert.match(prompt, /at most 4000 characters/)
  assert.match(prompt, /An over-budget memory field or skill content is saved rather than failing the run/)
  assert.match(prompt, /at most 200 entries/)
  assert.match(prompt, /at most 2000 characters/)
  assert.match(prompt, /at most 500 characters/)
  assert.match(prompt, /This role owns both memory and workflow capture; there is no separate distill role/)
  assert.match(prompt, /deleteFields/)
  assert.match(prompt, /deleteSkills/)
  assert.match(prompt, /knowledge_query/)
  assert.match(prompt, /Call the skill tool with the exact name/)
  assert.doesNotMatch(prompt, /distill role that/)
  assert.equal(prompt.split('\n')[0], 'You are Dream.')

  assert.doesNotMatch(prompt, /中文对照|始终遵守|阶段 0 ——|输入（Inputs）/, 'the prompt stays English-only')
})

test('the knowledge reference format the Dream prompt gives is the one knowledge_get accepts', async () => {
  const { entry } = await store.addKnowledge('Dream reference fact.')
  try {
    const [global] = await store.getKnowledge([`global:${entry.id}`])
    assert.equal(global.entry.text, 'Dream reference fact.')
    await assert.rejects(store.getKnowledge([`#global:${entry.id}`]), /valid id/)
  } finally {
    await store.deleteKnowledge(entry.id)
  }
})

test('candidate collection only takes finished tasks in the window that have readable records', async () => {
  await mkdir(PROJECT, { recursive: true })
  await store.writeSessionRecord('worker-recent', '# recent record\n')
  const tasks = [
    { id: '1'.repeat(16), title: 'Recent', projectRoot: PROJECT, status: 'completed', mode: 'change',
      workerSessionId: 'worker-recent', updatedAt: '2026-12-08T00:00:00.000Z' },
    { id: '2'.repeat(16), title: 'Running', projectRoot: PROJECT, status: 'running', mode: 'change',
      workerSessionId: 'worker-running', updatedAt: '2026-12-08T00:00:00.000Z' },
    { id: '3'.repeat(16), title: 'Old', projectRoot: PROJECT, status: 'completed', mode: 'change',
      workerSessionId: 'worker-old', updatedAt: '2026-10-01T00:00:00.000Z' },
    { id: '4'.repeat(16), title: 'Other project', projectRoot: join(home, 'other'), status: 'completed',
      mode: 'change', workerSessionId: 'worker-other', updatedAt: '2026-12-08T00:00:00.000Z' },
    { id: '5'.repeat(16), title: 'No record', projectRoot: PROJECT, status: 'failed', mode: 'change',
      workerSessionId: 'worker-missing', updatedAt: '2026-12-07T00:00:00.000Z' },
  ]
  const { candidates, since } = await memoryConsolidationCandidates({
    projectRoot: PROJECT, tasks, store, since: NOW - 10 * 86_400_000, now: NOW,
  })
  assert.equal(since, '2026-11-29T00:00:00.000Z')
  assert.deepEqual(candidates.map(candidate => candidate.title), ['Recent', 'No record'])
  assert.match(candidates[0].recordPath, /sessions\/[a-f0-9]{64}\.md$/)
  assert.equal(candidates[1].recordPath, undefined)
  const fallback = await memoryConsolidationCandidates({ projectRoot: PROJECT, tasks, store, now: NOW })
  assert.match(fallback.since, /^2026-11-09T00:00:00\.000Z$/)
  assert.equal(fallback.candidates.length, 2)
})

test('runMemoryConsolidation merges fields, writes skills, deletes stale content and reports the fixed summary', async () => {
  const tasks = await seedProject()
  const value = structured({
    userProfile: 'Prefers concise reports.',
    responsibilities: 'Keep the notes accurate.',
    sharedSkills: [{
      name: 'superagent-shared-memory',
      description: 'Inspect before changing.',
      content: 'Read the repository first.',
    }],
    projectSkills: [{
      name: 'superagent-project-memory',
      description: 'Run the project tests.',
      content: 'Run npm test before reporting.',
    }],
    deleteFields: ['positioning'],
    deleteSkills: [{ scope: 'project', name: 'old-project-skill' }],
    skipped: ['Skipped one-off status.'],
    workflowCandidates: 'superagent-project-memory',
  })
  const { ctx, activations } = consolidationContext(value, {
    onStart: async () => {
      await store.updateKnowledge('1', 'Corrected global fact.')
      await store.addKnowledge('New global fact.')
      await store.addKnowledge('Kept project fact.', { scope: 'project', projectRoot: PROJECT })
      await store.deleteKnowledge('1', { scope: 'project', projectRoot: PROJECT })
      await store.addKnowledge('New project fact.', { scope: 'project', projectRoot: PROJECT })
    },
  })
  const parent = routerAgent()
  const result = await runMemoryConsolidation(ctx, {
    projectRoot: PROJECT, parent, trigger: 'manual', tasks, now: NOW,
  })
  assert.equal(activations.length, 1)
  const spec = activations[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.agentPreset, 'superagent-lite-worker')
  assert.equal(spec.parent, parent)
  assert.equal(spec.cwd, PROJECT)
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.maxDepth, 2)
  assert.equal(spec.label, 'Dream')
  assert.deepEqual(spec.promptSource, { kind: 'agent-message', form: 'relay', senderSessionId: parent.id })
  assert.equal(spec.outputSchema, memoryConsolidationOutputSchema)
  assert.match(spec.prompt[0].text, /session record .*sessions\/[a-f0-9]{64}\.md/)
  assert.doesNotMatch(spec.prompt[0].text, /Always run npm test before reporting\./)

  const memory = await store.readMemory(PROJECT)
  assert.equal(memory.global.userProfile, 'Prefers concise reports.')
  assert.equal(memory.project.responsibilities, 'Keep the notes accurate.')
  assert.equal(memory.project.positioning, '')
  assert.deepEqual(await store.readSkill('global', PROJECT), {
    description: 'Inspect before changing.', content: 'Read the repository first.', author: 'memory',
  })
  assert.deepEqual(await store.readSkill('project', PROJECT), {
    description: 'Run the project tests.', content: 'Run npm test before reporting.', author: 'memory',
  })
  assert.deepEqual(await store.readSkill('project', PROJECT, 'old-project-skill'), undefined)
  const knowledge = await store.readKnowledgeBases(PROJECT)
  assert.deepEqual(knowledge.global.map(entry => entry.text), ['New global fact.', 'Corrected global fact.'])
  assert.deepEqual(knowledge.project.map(entry => entry.text), ['New project fact.', 'Kept project fact.'])
  assert.deepEqual(result.changed.memory.sort(), ['responsibilities', 'userProfile'])
  assert.deepEqual(result.changed.cleared, ['positioning'])
  assert.deepEqual(result.changed.skills, [
    { scope: 'project', name: 'superagent-project-memory' },
    { scope: 'global', name: 'superagent-shared-memory' },
  ])
  assert.deepEqual(result.changed.deletedSkills, [{ scope: 'project', name: 'old-project-skill' }])
  assert.deepEqual(result.changed.knowledge, { added: 3, updated: 1, deleted: 1, skipped: 0 })
  assert.equal(result.summary.consolidated, 1)
  assert.equal(result.summary.updated, 8)
  assert.equal(result.summary.deleted, 3)
  assert.equal(result.summary.skipped, 1)
  assert.equal(result.summary.workflowCandidates, 'superagent-project-memory')
  assert.equal(result.summary.health.memoryFields, 2)
  assert.equal(result.summary.health.projectKnowledge, 2)
  assert.equal(result.summary.health.projectSkills, 1)
})

test('Dream saves memory fields and skill content beyond the 4000-character budget instead of failing', async () => {
  const projectRoot = join(home, 'long-field-project')
  await store.writeProject(projectRoot, { positioning: 'Existing positioning.' })
  const longField = 'x'.repeat(4_001)
  const longBody = 'y'.repeat(4_001)
  const value = structured({
    responsibilities: longField,
    projectSkills: [{ name: 'long-body-skill', description: 'Long body.', content: longBody }],
  })
  const { ctx } = consolidationContext(value)
  const result = await runMemoryConsolidation(ctx, {
    projectRoot, parent: routerAgent(), trigger: 'manual', tasks: [], now: NOW,
  })
  assert.equal((await store.readProject(projectRoot)).responsibilities, longField,
    'an over-budget memory field is saved instead of failing the run')
  assert.equal((await store.readSkill('project', projectRoot, 'long-body-skill')).content, longBody,
    'over-budget skill content is saved instead of failing the run')
  assert.deepEqual(result.changed.memory, ['responsibilities'])
  assert.deepEqual(result.changed.skills, [{ scope: 'project', name: 'long-body-skill' }])
})

test('a consolidation with nothing to inspect returns a no-op without starting a model', async () => {
  const empty = join(home, 'empty-project')
  await mkdir(empty, { recursive: true })
  await store.writeGlobal({ userProfile: '' })
  for (const entry of (await store.readKnowledgeBases()).global) {
    await store.deleteKnowledge(entry.id)
  }
  await store.deleteSkill('global', undefined, 'superagent-shared-memory')
  const { ctx, activations } = consolidationContext(structured())
  const result = await runMemoryConsolidation(ctx, {
    projectRoot: empty, parent: routerAgent(), trigger: 'auto', tasks: [], now: NOW,
  })
  assert.equal(activations.length, 0)
  assert.equal(result.noop, true)
  assert.equal(result.trigger, 'auto')
  assert.equal(result.summary.consolidated, 0)
  assert.equal(result.at, new Date(NOW).toISOString())
})

test('a consolidator start resolves a live Router, records each run and leaves manual-only state idle', async () => {
  const tasks = await seedProject()
  const value = structured({ userProfile: 'Updated profile.' })
  const { ctx, parent } = consolidatorContext(value, { tasks })
  const consolidator = createMemoryConsolidator(ctx, { now: () => NOW })
  const started = await consolidator.start(PROJECT, { trigger: 'manual', tasks })
  assert.deepEqual(started, { started: true, running: true })
  await consolidator.idle()
  const record = await readMemoryConsolidationProject(PROJECT)
  assert.equal(record.lastAttemptAt, new Date(NOW).toISOString())
  assert.ok(record.lastRunAt)
  assert.equal(record.lastTrigger, 'manual')
  assert.equal(record.lastError, undefined)
  assert.equal(record.lastResult.summary.consolidated, 1)
  assert.equal((await consolidator.status(PROJECT)).running, false)
  assert.equal(findMemoryConsolidationRouter(ctx, PROJECT, tasks), parent)
  assert.equal(findMemoryConsolidationRouter(ctx, join(home, 'other'), tasks), undefined)
  const helper = { id: 'consolidator', session: { header: { origin: 'subagent' } }, ctx: {} }
  const helperCtx = { ...ctx, agents: { get: () => undefined, list: () => [helper] } }
  assert.equal(findMemoryConsolidationRouter(helperCtx, PROJECT, []), undefined)

  await saveMemoryConsolidationSettings({ mode: 'blacklist', autoIntervalDays: null })
  await saveMemoryConsolidationConfig({
    mode: 'blacklist',
    autoIntervalDays: null,
    projects: [{ projectRoot: PROJECT, listed: false }],
  })
  assert.deepEqual(await consolidator.tick({ at: NOW + 10 * 86_400_000, tasks }), [])
  await saveMemoryConsolidationConfig({
    mode: 'blacklist',
    autoIntervalDays: 1,
    projects: [{ projectRoot: PROJECT, listed: false }],
  })
  const due = await consolidator.tick({ at: NOW + 2 * 86_400_000, tasks })
  assert.deepEqual(due, [PROJECT])
  await consolidator.idle()
  assert.equal((await readMemoryConsolidationProject(PROJECT)).lastTrigger, 'auto')

  const overview = await consolidator.overview()
  assert.deepEqual(overview.settings, { mode: 'blacklist', autoIntervalDays: 1 })
  assert.deepEqual(overview.projects, [{ projectRoot: PROJECT, listed: false }])
  assert.deepEqual(overview.running, [])
  assert.ok(overview.log.length <= MAX_CONSOLIDATION_LOG)
  assert.equal(overview.log[0].event, 'completed')
  assert.equal(overview.log[0].trigger, 'auto')
  assert.deepEqual(overview.log[0].summary, { consolidated: 0, updated: 0, deleted: 0, skipped: 0 })
  assert.deepEqual(overview.log.at(-1), {
    at: new Date(NOW).toISOString(),
    projectRoot: PROJECT,
    trigger: 'manual',
    event: 'started',
  })

  const missing = createMemoryConsolidator({ logger: { warn() {} }, agents: { get() {}, list: () => [] } }, { now: () => NOW })
  await assert.rejects(missing.start(PROJECT, { trigger: 'manual', tasks }), /No live Router Session/)
  consolidator.dispose()
  missing.dispose()
})

test('automatic consolidation uses the global interval, each project last attempt and the blacklist/whitelist mode', async () => {
  const roots = ['auto-a', 'auto-b', 'auto-c', 'auto-d', 'auto-e', 'auto-f'].map(name => join(home, name))
  for (const root of roots) await mkdir(root, { recursive: true })
  const tasks = roots.map((projectRoot, index) => ({
    id: String(index + 21).repeat(16),
    title: `Automatic ${index}`,
    projectRoot,
    parentSessionId: 'router-auto',
    workerSessionId: `worker-auto-${index}`,
    mode: 'change',
    status: 'completed',
    updatedAt: new Date(NOW).toISOString(),
    createdAt: new Date(NOW).toISOString(),
  }))
  const parent = routerAgent('router-auto')
  const { ctx } = consolidatorContext(structured(), { tasks, parent })
  const consolidator = createMemoryConsolidator(ctx, { now: () => NOW, store })
  const path = join(home, '.dsh', 'superagent-lite', 'memory-consolidation.json')
  await mkdir(join(home, '.dsh', 'superagent-lite'), { recursive: true })
  const key = root => createHash('sha256').update(root).digest('hex')
  const attempted = new Date(NOW).toISOString()
  const seed = async (mode, autoIntervalDays, records) => {
    await writeFile(path, JSON.stringify({
      version: 3,
      settings: { mode, autoIntervalDays },
      projects: Object.fromEntries(records.map(([root, listed, lastAttemptAt]) => [key(root), {
        projectRoot: root, listed, lastAttemptAt,
      }])),
      log: [],
    }))
  }
  // Blacklist: a listed project stays out and a fresh project is not due.
  const fresh = new Date(NOW + 1.5 * 86_400_000).toISOString()
  await seed('blacklist', 1, [
    [roots[0], false, attempted], [roots[1], true, attempted],
    [roots[2], true, attempted], [roots[3], false, fresh],
    [roots[4], false, fresh], [roots[5], false, fresh],
  ])
  assert.deepEqual(await consolidator.tick({ at: NOW + 2 * 86_400_000, tasks }), [roots[0]])
  await consolidator.idle()
  // Whitelist: only listed projects participate, and a fresh one is not due.
  await seed('whitelist', 1, [
    [roots[0], false, fresh], [roots[1], false, fresh],
    [roots[2], true, attempted], [roots[3], false, attempted],
    [roots[4], false, attempted], [roots[5], true, fresh],
  ])
  assert.deepEqual(await consolidator.tick({ at: NOW + 2 * 86_400_000, tasks }), [roots[2]])
  await consolidator.idle()
  // The interval is global: a 30-day interval keeps a project that ran two days ago idle.
  await seed('blacklist', 30, roots.map(root => [root, false, attempted]))
  assert.deepEqual(await consolidator.tick({ at: NOW + 2 * 86_400_000, tasks }), [])
  await consolidator.idle()
  // Manual only disables every project.
  await seed('blacklist', null, roots.map(root => [root, false, attempted]))
  assert.deepEqual(await consolidator.tick({ at: NOW + 2 * 86_400_000, tasks }), [])
  consolidator.dispose()
})

test('the consolidation panel requires owner access, validates actions and starts one run', async () => {
  const calls = []
  const status = {
    projectRoot: PROJECT, running: false, lastRunAt: '2026-12-08T00:00:00.000Z',
    lastResult: { summary: { consolidated: 1 } },
  }
  const consolidator = {
    overview: async () => ({
      settings: { mode: 'whitelist', autoIntervalDays: 7 },
      projects: [{ projectRoot: PROJECT, listed: true }],
      running: [PROJECT],
      log: [{
        at: '2026-12-08T00:00:00.000Z', projectRoot: PROJECT, trigger: 'manual', event: 'completed',
        summary: { consolidated: 1, updated: 0, deleted: 0, skipped: 0 },
      }],
    }),
    status: async root => ({ ...status, projectRoot: root }),
    start: async (root, options) => { calls.push({ root, options }); return { started: true, running: true } },
    saveConfig: async value => { calls.push({ config: value }); return value },
  }
  const handler = createMemoryConsolidatorHandler(
    { admit: () => ({ peer: { principal: { kind: 'owner' } } }) }, consolidator,
  )
  const request = async (method, url = '/superagent-lite/memory-consolidator', body, headers = {}) => {
    const result = {}
    const req = {
      method, url, headers,
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body))
      },
    }
    const res = {
      writeHead(value, values) { Object.assign(result, { status: value, headers: values }); return this },
      end(value) { result.body = value },
    }
    await handler(req, res)
    return result
  }
  const initial = await request('GET')
  assert.equal(initial.status, 200)
  assert.deepEqual(JSON.parse(initial.body).settings, { mode: 'whitelist', autoIntervalDays: 7 })
  assert.deepEqual(JSON.parse(initial.body).projects, [{ projectRoot: PROJECT, listed: true }])
  assert.deepEqual(JSON.parse(initial.body).running, [PROJECT])
  assert.equal(JSON.parse(initial.body).log[0].event, 'completed')
  assert.deepEqual(JSON.parse(initial.body).limits.autoIntervalDays, MEMORY_CONSOLIDATION_INTERVALS)
  assert.deepEqual(JSON.parse(initial.body).limits.modes, MEMORY_CONSOLIDATION_MODES)
  assert.equal(JSON.parse(initial.body).limits.budgets.projectSkills, 10)
  const scoped = await request('GET', `/superagent-lite/memory-consolidator?projectRoot=${encodeURIComponent(PROJECT)}`)
  assert.equal(JSON.parse(scoped.body).project.lastRunAt, status.lastRunAt)
  assert.equal((await request('GET', '/superagent-lite/memory-consolidator?projectRoot=relative')).status, 400)

  const config = {
    mode: 'blacklist',
    autoIntervalDays: 3,
    projects: [{ projectRoot: PROJECT, listed: false }],
  }
  const saved = await request('POST', undefined, config, { 'content-type': 'application/json' })
  assert.equal(saved.status, 200)
  assert.deepEqual(JSON.parse(saved.body).settings, { mode: 'blacklist', autoIntervalDays: 3 })
  assert.deepEqual(JSON.parse(saved.body).projects, config.projects)
  assert.deepEqual(calls.at(-1), { config })
  assert.equal((await request('POST', undefined, { mode: 'both' }, { 'content-type': 'application/json' })).status, 400)
  assert.equal((await request('POST', undefined, { autoIntervalDays: 2 }, { 'content-type': 'application/json' })).status, 400)
  assert.equal((await request('POST', undefined, {
    mode: 'blacklist', projects: [{ projectRoot: PROJECT, autoIntervalDays: 2 }],
  }, { 'content-type': 'application/json' })).status, 400)
  assert.equal((await request('POST', undefined, {
    mode: 'blacklist', projects: [{ projectRoot: 'relative' }],
  }, { 'content-type': 'application/json' })).status, 400)
  assert.equal((await request('POST', undefined, { action: 'unknown' }, { 'content-type': 'application/json' })).status, 400)
  const run = await request('POST', undefined, { action: 'run', projectRoot: PROJECT }, { 'content-type': 'application/json' })
  assert.equal(run.status, 202)
  assert.deepEqual(JSON.parse(run.body).started, true)
  assert.deepEqual(calls.at(-1), { root: PROJECT, options: { trigger: 'manual' } })
  assert.equal((await request('PUT')).status, 405)
  assert.equal((await request('POST', undefined, config, { 'content-type': 'text/plain' })).status, 415)

  for (const admission of [{ rejection: 401 }, { peer: { principal: { kind: 'guest' } } }]) {
    const denied = createMemoryConsolidatorHandler({ admit: () => admission }, consolidator)
    const result = {}
    await denied({ method: 'GET', headers: {} }, {
      writeHead(status, headers) { Object.assign(result, { status, headers }); return this },
      end() {},
    })
    assert.equal(result.status, admission.rejection ?? 403)
  }
})

test('the consolidator output schema is accepted by the installed Host when present', async () => {
  if (!process.env.DSH_INSTALL_DIR) return
  const { pathToFileURL } = await import('node:url')
  const modulePath = join(process.env.DSH_INSTALL_DIR, 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
  let tools
  try {
    tools = await import(pathToFileURL(modulePath))
  } catch {
    return
  }
  if (typeof tools.assertObjectJsonSchema !== 'function' || typeof tools.validateJsonSchemaValue !== 'function') return
  tools.assertObjectJsonSchema(memoryConsolidationOutputSchema)
  assert.deepEqual(tools.validateJsonSchemaValue(memoryConsolidationOutputSchema, structured({
    userProfile: 'A profile.',
    skipped: ['A one-off detail.'],
    workflowCandidates: 'none',
  })), [])
})

test('the state document keeps only known project and log fields', async () => {
  const path = join(home, '.dsh', 'superagent-lite', 'memory-consolidation.json')
  await writeFile(path, JSON.stringify({
    version: 3,
    settings: { mode: 'whitelist', autoIntervalDays: 7 },
    projects: {
      a: {
        projectRoot: PROJECT, listed: true,
        lastRunAt: '2026-12-08T00:00:00.000Z', ignored: 'x',
      },
      b: { projectRoot: 'relative' },
      c: null,
    },
    log: [
      {
        at: '2026-12-08T00:00:00.000Z', projectRoot: PROJECT, trigger: 'auto', event: 'completed',
        summary: { consolidated: 1 }, ignored: 'x',
      },
      null,
      { at: '2026-12-08T00:00:00.000Z', projectRoot: PROJECT, trigger: 'nobody', event: 'started' },
    ],
  }))
  const state = await readMemoryConsolidationState()
  assert.equal(state.version, 3)
  assert.deepEqual(state.settings, { mode: 'whitelist', autoIntervalDays: 7 })
  assert.equal(Object.keys(state.projects).length, 1)
  const record = Object.values(state.projects)[0]
  assert.equal(record.ignored, undefined)
  assert.equal(record.autoIntervalDays, undefined)
  assert.equal(record.listed, true)
  assert.equal(state.log.length, 1)
  assert.equal(state.log[0].ignored, undefined)
  assert.deepEqual(state.log[0].summary, { consolidated: 1 })
  await writeFile(path, JSON.stringify({ version: 99, settings: {}, projects: {} }))
  assert.equal((await readMemoryConsolidationState()).version, 3)
})

test('an invalid skill deletion is rejected before the consolidation writes any field', async () => {
  const root = join(home, 'reject-project')
  await mkdir(join(root, '.dsh', 'skills', 'manual-skill'), { recursive: true })
  await writeFile(join(root, '.dsh', 'skills', 'manual-skill', 'SKILL.md'),
    '---\nname: manual-skill\ndescription: "Manual skill."\n---\n\nManual body.\n')
  await store.writeProject(root, { responsibilities: 'Keep this responsibility.' })
  const { ctx, activations } = consolidationContext(structured({
    responsibilities: 'Changed responsibility.',
    deleteSkills: [{ scope: 'project', name: 'manual-skill' }],
  }))
  await assert.rejects(runMemoryConsolidation(ctx, {
    projectRoot: root, parent: routerAgent(), trigger: 'manual', tasks: [], now: NOW,
  }), /not managed by memory/)
  assert.equal(activations.length, 1)
  assert.equal((await store.readProject(root)).responsibilities, 'Keep this responsibility.')
})

test('a Dream run is a Router helper and does not take a panel worker slot', async () => {
  const root = PROJECT
  await store.writeProject(root, { responsibilities: 'Keep this responsibility.' })
  const tasks = [{
    id: 'e'.repeat(16),
    title: 'Active worker',
    projectRoot: PROJECT,
    parentSessionId: 'router-no-slot',
    workerSessionId: 'worker-active',
    mode: 'change',
    status: 'starting',
    updatedAt: new Date(NOW).toISOString(),
    createdAt: new Date(NOW).toISOString(),
  }]
  await saveWorkerSettings({ ...defaultWorkerSettings(), maxWorkers: 1 })
  const { ctx } = consolidatorContext(structured(), { tasks, parent: routerAgent('router-no-slot') })
  const consolidator = createMemoryConsolidator(ctx, { now: () => NOW, store })
  assert.equal(occupiedSlots(ctx, tasks, NOW), 1)
  assert.equal((await listTasks()).length, 0)
  assert.deepEqual(await consolidator.start(root, { tasks }), { started: true, running: true })
  await consolidator.idle()
  // Dream is a helper, not a Task: it adds no Task record and therefore takes
  // no slot from the panel's maxWorkers limit, even while that one slot is busy.
  assert.equal((await listTasks()).length, 0)
  assert.equal(occupiedSlots(ctx, tasks, NOW), 1)
  consolidator.dispose()
})

test('consolidation runs under one Router are serialized so every helper claim survives', async () => {
  const rootA = join(home, 'serial-a')
  const rootB = join(home, 'serial-b')
  await mkdir(rootA, { recursive: true })
  await mkdir(rootB, { recursive: true })
  await store.writeProject(rootA, { responsibilities: 'Project A responsibility.' })
  await store.writeProject(rootB, { responsibilities: 'Project B responsibility.' })
  const tasks = [rootA, rootB].map((projectRoot, index) => ({
    id: String(index + 1).repeat(16),
    title: `Serial ${index + 1}`,
    projectRoot,
    parentSessionId: 'router-serial',
    workerSessionId: `worker-serial-${index}`,
    mode: 'change',
    status: 'completed',
    updatedAt: new Date(NOW).toISOString(),
    createdAt: new Date(NOW).toISOString(),
  }))
  const parent = routerAgent('router-serial')
  const claims = []
  const { claimHelper } = await import('../src/helper-guard.js')
  const ctx = {
    logger: { warn() {} },
    agents: { get: id => id === parent.id ? parent : undefined, list: () => [parent] },
    agentPresets: { composedPreset: () => 'superagent-lite' },
    workingDirectory: { get: () => undefined },
    subagents: {
      async startActivation(spec) {
        await new Promise(resolve => setTimeout(resolve, 10))
        claims.push(Boolean(claimHelper(spec.parent.session.id)))
        return { childId: 'serial-consolidator', result: Promise.resolve({ stopReason: 'completed', structured: structured() }) }
      },
    },
  }
  const consolidator = createMemoryConsolidator(ctx, { now: () => NOW, store })
  const results = await Promise.all([
    consolidator.runNow(rootA, { tasks }),
    consolidator.runNow(rootB, { tasks }),
  ])
  assert.deepEqual(claims, [true, true])
  assert.equal(results[0].summary.consolidated, 1)
  assert.equal(results[1].summary.consolidated, 1)
  await consolidator.idle()
  consolidator.dispose()
})
