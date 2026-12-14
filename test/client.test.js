import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createContext, runInContext } from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

function setup({ fetch, openSession, language = 'en', timers = {} }) {
  const schedule = timers.setTimeout ?? setTimeout
  const cancel = timers.clearTimeout ?? clearTimeout
  let definition
  let dictionary
  const slots = new Map()
  const state = []
  const refs = []
  const effects = []
  let stateIndex
  let refIndex
  let effectIndex
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const index = stateIndex++
      if (!(index in state)) state[index] = initial
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
    },
    useRef(initial) {
      const index = refIndex++
      return refs[index] ??= { current: initial }
    },
    useId: () => 'panel-heading',
    useEffect(effect, dependencies = []) {
      const index = effectIndex++
      const previous = effects[index]
      if (previous && previous.dependencies.length === dependencies.length &&
          previous.dependencies.every((value, position) => Object.is(value, dependencies[position]))) return
      previous?.dispose?.()
      effects[index] = { dependencies, dispose: effect() }
    },
  }
  runInContext(source, createContext({
    window: { __ModuleLoader__: { load(value) { definition = value } } }, fetch, AbortController, URL,
    setTimeout: schedule, clearTimeout: cancel,
  }))
  const plugin = definition.factory(name => {
    assert.equal(name, 'react')
    return React
  })
  let localeDisposed = false
  const applyDisposers = []
  const ctx = {
    effect(effect) { applyDisposers.push(effect()) },
    get(name) {
      assert.equal(name, 'uiWorkspace')
      return openSession ? { openSession } : undefined
    },
    slots: {
      inject(name, effect) {
        const dispose = effect()
        assert.equal(slots.has(name), true)
        applyDisposers.push(dispose)
      },
      register(options, Component) {
        slots.set(options.name, { options, Component })
        return () => slots.delete(options.name)
      },
    },
    locale: {
      register(namespace, value) {
        assert.equal(namespace, 'superagent-lite')
        dictionary = value[language]
        return () => { localeDisposed = true }
      },
      bind: () => (key, params) => dictionary[key]?.replace(/\{(\w+)\}/g,
        (placeholder, name) => params?.[name] ?? placeholder),
    },
  }
  plugin.apply(ctx)
  const main = slots.get('main')
  return {
    definition, slots,
    render() {
      stateIndex = refIndex = effectIndex = 0
      return main.Component({ t: ctx.locale.bind(), ...main.options.inject() })
    },
    dispose() {
      for (const { dispose } of effects) dispose?.()
      for (const dispose of applyDisposers.reverse()) dispose()
      assert.equal(slots.size, 0)
      assert.equal(localeDisposed, true)
    },
  }
}

function nodes(value) {
  return value?.type ? [value, ...(value.children ?? []).flatMap(nodes)] : []
}

function text(value) {
  if (typeof value === 'string') return value
  return value?.children?.map(text).join('') ?? ''
}

const flush = () => new Promise(resolve => setImmediate(resolve))
const byClass = (tree, className) => nodes(tree).filter(node => node.props?.className === className)
const button = (tree, label) => nodes(tree).filter(node => node.type === 'button' && text(node) === label).at(-1)
const filterButton = (tree, label) => nodes(tree).find(node => node.type === 'button' && text(node).startsWith(label))
const tab = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.props?.role === 'tab' && text(node).startsWith(label))
const buttons = (tree, label) => nodes(tree).filter(node => node.type === 'button' && text(node) === label)
const select = (tree, predicate) => nodes(tree).find(node => node.type === 'select' && predicate?.(node))

const task = overrides => {
  const value = {
    id: 'a', title: 'Task A', projectRoot: '/one', mode: 'change', status: 'unmerged',
    workerSessionId: 'worker-a', parentSessionId: 'parent-a', updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
  if (value.stoppable === undefined) value.stoppable = value.status === 'running' || value.queued === true
  if (value.deletable === undefined) value.deletable = true
  return value
}

const gitFacts = overrides => ({
  branch: 'sl-a', baseBranch: 'main', reviewed: true, approved: true, merged: false, hasCommits: true,
  canMerge: true, canPublish: true, canReview: false, canDelete: false,
  ...overrides,
})

function detail(overrides = {}) {
  return {
    branches: [{ name: 'main', current: true }, { name: 'release', current: false }],
    remotes: [{ name: 'origin', fetchUrl: 'https://github.com/owner/repo.git', pushUrl: 'https://github.com/owner/repo.git', repository: 'owner/repo' }],
    gh: { ok: true, account: 'octocat' },
    commits: [], files: [],
    ...overrides,
  }
}

test('renders the six status categories, navigation and session links without a Git delivery block', async () => {
  const requests = []
  const opened = []
  const tasks = [
    task({ prUrl: 'https://github.com/owner/repo/pull/1', git: gitFacts(), status: 'unmerged', land: true }),
    task({ id: 'b', title: 'Task B', status: 'running', workerSessionId: 'worker-b' }),
  ]
  const board = setup({
    fetch: async (path, options) => {
      requests.push({ path, options })
      return { ok: true, json: async () => ({ tasks }) }
    },
    openSession: target => opened.push(target),
    language: 'zh',
  })
  assert.equal(board.definition.id, '@lmq00/superagent-lite')
  const sidebar = board.slots.get('sidebar.panellist')
  assert.equal(sidebar.options.label(), '项目任务')

  assert.match(text(board.render()), /正在加载任务/)
  await flush()
  let tree = board.render()
  assert.match(text(tree), /未合并的任务可以合并或提交 PR/)
  assert.match(text(tree), /Task A/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /已授权落地/)
  for (const label of ['未合并1', '运行中1', '未审查0', '已完成0', '失败0', '仅回答0']) assert.ok(text(tree).includes(label), label)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['未合并1', '运行中1'])
  assert.equal(byClass(tree, 'sl-git-section').length, 0)
  assert.doesNotMatch(text(tree), /Git 交付/)
  assert.deepEqual(nodes(tree).filter(node => node.type === 'a').map(node => node.props.href),
    ['https://github.com/owner/repo/pull/1'])
  // Only the project filter remains; the team filter is gone.
  const taskSelects = nodes(tree).filter(node => node.type === 'select')
  assert.equal(taskSelects.length, 1)
  assert.deepEqual(taskSelects[0].children.map(node => node.props.value), ['', '/one'])

  nodes(tree).find(node => node.type === 'button' && text(node) === 'Worker 会话').props.onClick()
  nodes(tree).find(node => node.type === 'button' && text(node) === 'Router 会话').props.onClick()
  assert.equal(opened[0].childSessionId, 'worker-a')
  assert.equal(opened[0].parentSessionId, 'parent-a')
  assert.equal(opened[1], 'parent-a')

  filterButton(tree, '未审查').props.onClick()
  tree = board.render()
  assert.match(text(tree), /该状态下暂无任务/)
  filterButton(tree, '全部').props.onClick()
  tree = board.render()
  button(tree, '刷新').props.onClick()
  assert.match(text(board.render()), /正在加载任务/)
  await flush()
  assert.match(text(board.render()), /Task A/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 2)
  for (const request of requests) {
    assert.equal(request.options.method, 'GET')
    assert.equal(request.options.credentials, 'same-origin')
  }
  board.dispose()
  assert.ok(requests.every(request => request.options.signal.aborted))
})

test('keeps the task list scrollable beside the settings tab', async () => {
  const requests = []
  const tasks = Array.from({ length: 12 }, (_, index) => task({
    id: `t${index}`, title: `Task ${index + 1}`,
  }))
  const board = setup({
    fetch: async path => {
      requests.push(path)
      return { ok: true, json: async () => ({ tasks }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  const tree = board.render()
  const tabs = nodes(tree).filter(node => node.type === 'button' && node.props?.role === 'tab')
  assert.deepEqual(tabs.map(node => text(node)), ['项目任务', '设置', '记忆系统', '分支 / worktree'])
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.equal(tabs[1].props['aria-selected'], false)
  assert.equal(tabs[2].props['aria-selected'], false)
  assert.equal(tabs[3].props['aria-selected'], false)
  assert.match(source, /\.sl-board\{[^}]*height:100%[^}]*overflow:hidden/)
  assert.match(source, /\.sl-scroll\{[^}]*flex:1[^}]*overflow-y:auto/)
  assert.equal(byClass(tree, 'sl-scroll').length, 1)
  assert.match(text(byClass(tree, 'sl-scroll')[0]), /Task 1/)
  assert.equal(byClass(tree, 'sl-task').length, 12)
  assert.equal(requests.filter(path => path === '/superagent-lite/tasks').length, 1)
  board.dispose()
})

test('the settings tab edits the worker model, concurrency limit and archive cleanup', async () => {
  const requests = []
  let saved = { workerModel: null, maxWorkers: 3, archiveLimitBytes: 1024 ** 3 }
  const catalog = {
    default: { provider: 'deepseek', model: 'deepseek-chat' },
    groups: [{ id: 'deepseek', name: 'DeepSeek', models: [
      { id: 'deepseek-chat', name: 'Chat' },
      { id: 'deepseek-reasoner', name: 'Reasoner', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ] }],
    failures: [],
  }
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [] }) }
      if (path === '/superagent-lite/worker-settings' && options.method === 'POST') {
        const body = JSON.parse(options.body)
        if (body.action === 'clean') {
          return {
            ok: true,
            json: async () => ({
              archive: { usage: { bytes: 0, entries: 0 }, cleaned: { bytes: 2048, entries: 3 } },
            }),
          }
        }
        saved = body
        return {
          ok: true,
          json: async () => ({
            settings: saved,
            archive: { usage: { bytes: 2048, entries: 3 }, cleaned: { bytes: 0, entries: 0 } },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          settings: saved,
          limits: {
            maxWorkers: { min: 1, max: 16 },
            archiveLimitBytes: { tiers: [10485760, 104857600, 524288000, 1024 ** 3, 5 * 1024 ** 3, 10 * 1024 ** 3, null] },
          },
          archive: { usage: { bytes: 2048, entries: 3 } },
          catalog,
        }),
      }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, '设置').props.onClick()
  tree = board.render()
  assert.equal(tab(tree, '设置').props['aria-selected'], true)
  assert.match(text(tree), /Worker 模型/)
  assert.match(text(tree), /留空时跟随 DSH 默认模型/)
  assert.match(text(tree), /并发 worker 上限/)
  assert.match(text(tree), /存档占用上限/)
  assert.match(text(tree), /已用 2 KB，共 3 个存档/)
  assert.match(text(tree), /DSH 当前默认/)
  const input = id => nodes(tree).find(node => node.type === 'input' && node.props?.id === id)
  input('panel-heading-provider').props.onChange({ target: { value: 'deepseek' } })
  tree = board.render()
  input('panel-heading-model').props.onChange({ target: { value: 'deepseek-reasoner' } })
  tree = board.render()
  input('panel-heading-effort').props.onChange({ target: { value: 'high' } })
  tree = board.render()
  input('panel-heading-provider').props.onChange({ target: { value: 'deepseek' } })
  nodes(tree).find(node => node.type === 'input' && node.props?.min === 1)
    .props.onChange({ target: { value: '2' } })
  tree = board.render()
  nodes(tree).find(node => node.type === 'input' && node.props?.type === 'radio' && node.props?.value === '10485760')
    .props.onChange({ target: { value: '10485760' } })
  tree = board.render()
  button(tree, '保存').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  const posts = requests.filter(request => request.path === '/superagent-lite/worker-settings' && request.options.method === 'POST')
  assert.equal(posts.length, 1)
  assert.deepEqual(JSON.parse(posts[0].options.body), {
    workerModel: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    maxWorkers: 2,
    archiveLimitBytes: 10 * 1024 ** 2,
  })
  assert.match(text(board.render()), /设置已保存/)
  tree = board.render()
  button(tree, '一键清理').props.onClick()
  for (let step = 0; step < 2; step += 1) {
    board.render()
    await flush()
  }
  const cleanPosts = requests.filter(request => request.path === '/superagent-lite/worker-settings' &&
    request.options.method === 'POST' && JSON.parse(request.options.body).action === 'clean')
  assert.equal(cleanPosts.length, 1)
  assert.match(text(board.render()), /已清理 3 个存档，释放 2 KB/)
  board.dispose()
})

test('the memory tab browses and deletes global memory, project memory, skills and global knowledge', async () => {
  const requests = []
  const tasks = [
    task({ id: 'a', projectRoot: '/two', updatedAt: '2026-02-01T00:00:00.000Z' }),
    task({ id: 'b', projectRoot: '/one', updatedAt: '2026-01-01T00:00:00.000Z' }),
  ]
  const sharedSkills = [{
    name: 'superagent-shared-memory', description: 'Shared inspection.', content: 'Inspect first.',
  }]
  const views = {
    '/one': {
      global: { userProfile: 'Prefers Chinese reports.' },
      project: { projectRoot: '/one', responsibilities: 'Keep the board accurate.', positioning: 'Local-first tools.' },
      knowledge: {
        global: [{
          id: '1', text: 'Run npm test before reporting.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        }],
        project: [{
          id: '1', text: 'The board is the first project.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        }],
      },
      skills: {
        global: sharedSkills,
        project: [
          { name: 'superagent-lite-test-conventions', description: 'Test conventions.', content: 'Prefer node --test.' },
          { name: 'superagent-project-memory', description: 'Keep the board accurate.', content: 'Run npm test.' },
        ],
      },
    },
    '/two': {
      global: { userProfile: 'Prefers Chinese reports.' },
      project: { projectRoot: '/two', responsibilities: 'Watch the second project.', positioning: '' },
      knowledge: {
        global: [{
          id: '1', text: 'Run npm test before reporting.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        }],
        project: [{
          id: '1', text: 'The second project keeps beta notes.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        }],
      },
      skills: {
        global: [{ name: 'superagent-shared-memory', description: 'Shared inspection guidance.', content: 'Inspect the repository first.' }],
        project: [{ name: 'superagent-project-memory', description: 'Project inspection guidance.', content: 'Run the project tests.' }],
      },
    },
  }
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      if (options.method === 'DELETE') {
        return {
          ok: true,
          json: async () => ({
            deleted: { kind: 'skill', scope: 'project', name: 'superagent-lite-test-conventions' },
            existed: true,
          }),
        }
      }
      const root = new URL(path, 'http://localhost').searchParams.get('projectRoot')
      return { ok: true, json: async () => views[root] }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, '记忆系统').props.onClick()
  tree = board.render()
  // The memory view loads when its tab is first selected.
  assert.equal(tab(tree, '记忆系统').props['aria-selected'], true)
  assert.match(text(tree), /正在加载任务/)
  await flush()
  tree = board.render()
  assert.equal(tab(tree, '项目任务').props['aria-selected'], false)
  assert.equal(tab(tree, '设置').props['aria-selected'], false)
  assert.match(text(tree), /查看并删除保存的项目记忆/)
  assert.match(text(tree), /全局记忆/)
  assert.match(text(tree), /用户画像/)
  assert.match(text(tree), /Prefers Chinese reports/)
  assert.match(text(tree), /全局 skill/)
  assert.match(text(tree), /superagent-shared-memory/)
  assert.match(text(tree), /Shared inspection/)
  assert.match(text(tree), /项目记忆/)
  assert.match(text(tree), /责任/)
  assert.match(text(tree), /Watch the second project/)
  assert.match(text(tree), /定位/)
  assert.match(text(tree), /未保存/)
  assert.match(text(tree), /全局 skill/)
  assert.match(text(tree), /Shared inspection guidance/)
  assert.match(text(tree), /项目 skill/)
  assert.match(text(tree), /Project inspection guidance/)
  assert.match(text(tree), /全局知识库1/)
  assert.match(text(tree), /Run npm test before reporting/)
  assert.match(text(tree), /项目知识库1/)
  assert.match(text(tree), /The second project keeps beta notes/)
  // The most recently updated task's project is the current project.
  const projectSelect = nodes(tree).find(node => node.type === 'select')
  assert.equal(projectSelect.props.value, '/two')
  // Deleting is an inline action with a confirmation dialog, not an edit form.
  const searchInput = nodes(tree).find(node => node.type === 'input' && node.props?.type === 'search')
  assert.ok(searchInput, 'the memory tab has a search box')
  assert.equal(searchInput.props['aria-label'], '搜索记忆')
  assert.equal(nodes(tree).filter(node => ['input', 'textarea'].includes(node.type)).length, 1)
  assert.equal(buttons(tree, '删除').length, 6)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'tabpanel').length, 1)

  projectSelect.props.onChange({ target: { value: '/one' } })
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /Keep the board accurate/)
  assert.match(text(tree), /Local-first tools/)
  assert.match(text(tree), /Test conventions/)
  assert.doesNotMatch(text(tree), /Prefer node --test/)
  // Skill content stays collapsed until the summary row is opened.
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-expanded'] === false &&
    text(node).includes('superagent-lite-test-conventions')).props.onClick()
  tree = board.render()
  assert.match(text(tree), /Prefer node --test/)
  assert.match(text(tree), /superagent-lite-test-conventions/)
  assert.doesNotMatch(text(tree), /未保存/)
  assert.doesNotMatch(text(tree), /Shared inspection guidance/)
  assert.match(text(tree), /全局知识库1/)
  assert.match(text(tree), /Run npm test before reporting/)
  assert.match(text(tree), /项目知识库1/)
  assert.match(text(tree), /The board is the first project/)
  assert.match(text(tree), /更新时间/)
  assert.equal(nodes(tree).filter(node => node.type === 'button' &&
    /^删除: /.test(node.props?.['aria-label'] ?? '')).length, 8)
  const memoryRequests = requests.filter(request => request.path.startsWith('/superagent-lite/memory'))
  assert.deepEqual(memoryRequests.map(request => new URL(request.path, 'http://localhost').searchParams.get('projectRoot')),
    ['/two', '/one'])
  for (const request of memoryRequests) {
    assert.equal(request.options.method, 'GET')
    assert.equal(request.options.credentials, 'same-origin')
    assert.equal(request.options.cache, 'no-store')
    assert.ok(request.options.signal)
  }

  const skillDelete = nodes(tree).find(node => node.type === 'button' &&
    node.props?.['aria-label'] === '删除: superagent-lite-test-conventions')
  assert.ok(skillDelete, 'the project skill has a delete button')
  skillDelete.props.onClick()
  tree = board.render()
  assert.match(text(tree), /删除记忆内容/)
  assert.match(text(tree), /superagent-lite-test-conventions/)
  buttons(tree, '删除').at(-1).props.onClick()
  await flush()
  tree = board.render()
  const deletes = requests.filter(request => request.options.method === 'DELETE')
  assert.equal(deletes.length, 1)
  const params = new URL(deletes[0].path, 'http://localhost').searchParams
  assert.equal(params.get('kind'), 'skill')
  assert.equal(params.get('scope'), 'project')
  assert.equal(params.get('name'), 'superagent-lite-test-conventions')
  assert.equal(params.get('projectRoot'), '/one')
  assert.equal(deletes[0].options.credentials, 'same-origin')
  assert.match(text(tree), /记忆内容已删除/)
  assert.doesNotMatch(text(tree), /Prefer node --test/)
  assert.match(text(tree), /Keep the board accurate/)
  board.dispose()
  assert.ok(requests.filter(request => request.options.signal).every(request => request.options.signal.aborted))
})

test('the memory tab filters all sections locally and keeps collapse, expand and delete behaviour', async () => {
  const requests = []
  const longProfile = 'Prefers terse reports. '.repeat(12)
  const longKnowledge = 'Keep the feedback loop short. '.repeat(8)
  const view = {
    global: { userProfile: longProfile },
    project: { projectRoot: '/one', responsibilities: 'Keep the board accurate.', positioning: 'Local-first tools.' },
    knowledge: {
      global: [
        {
          id: '7', text: 'Always run the test suite.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        },
        {
          id: '8', text: longKnowledge,
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
      project: [{
        id: '9', text: 'This project keeps its notes in the board.',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      }],
    },
    skills: {
      global: [{ name: 'shared-memory', description: 'Inspect the repository first.', content: 'Read AGENTS.md before editing.' }],
      project: [{ name: 'board-memory', description: 'Keep the board accurate.', content: 'Run npm test.' }],
    },
  }
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      return { ok: true, json: async () => view }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  const search = (value, current = board.render()) => {
    nodes(current).find(node => node.type === 'input' && node.props?.type === 'search')
      .props.onChange({ target: { value } })
    return board.render()
  }
  const cardCount = current => byClass(current, 'sl-memory-card').length
  const deleteLabels = current => nodes(current).filter(node => node.type === 'button' &&
    /^Delete: /.test(node.props?.['aria-label'] ?? '')).map(node => node.props['aria-label'])

  // Long memory and knowledge text is clamped until expanded; skill content
  // starts folded and shows only the name and description.
  assert.equal(cardCount(tree), 6)
  assert.match(text(tree), /Global knowledge base2/)
  assert.match(text(tree), /Project knowledge base1/)
  assert.match(text(tree), /This project keeps its notes in the board/)
  assert.match(text(tree), /Inspect the repository first/)
  assert.doesNotMatch(text(tree), /Read AGENTS.md before editing/)
  const profile = nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-field__value') && text(node).includes('Prefers terse'))
  assert.match(profile.props.className, /sl-memory-field__value--clamped/)
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Show more: User profile')
    .props.onClick()
  tree = board.render()
  assert.doesNotMatch(nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-field__value') && text(node).includes('Prefers terse'))
    .props.className, /--clamped/)
  const knowledgeText = nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-entry__text') &&
    text(node).includes('Keep the feedback loop short.'))
  assert.match(knowledgeText.props.className, /sl-memory-entry__text--clamped/)
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Show more: #8').props.onClick()
  tree = board.render()
  assert.equal(nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-entry__text') && text(node).includes('Keep the feedback loop short.'))
    .props.className.includes('--clamped'), false)

  // A project field and the project skill description match; the global
  // cards and the knowledge cards are hidden while filtering.
  tree = search('accurate')
  assert.equal(cardCount(tree), 2)
  assert.match(text(tree), /Keep the board accurate/)
  assert.match(text(tree), /board-memory/)
  assert.doesNotMatch(text(tree), /Prefers terse/)
  assert.doesNotMatch(text(tree), /Inspect the repository first/)
  assert.doesNotMatch(text(tree), /Global knowledge base/)
  // Delete stays available on a filtered row and still opens the confirmation.
  assert.ok(deleteLabels(tree).includes('Delete: Responsibilities'))
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Delete: Responsibilities')
    .props.onClick()
  tree = board.render()
  assert.match(text(tree), /Delete memory content/)
  button(tree, 'Cancel').props.onClick()
  board.render()

  // Matching is case-insensitive and searches skill content, which stays
  // collapsed until opened.
  tree = search('TEST')
  assert.equal(cardCount(tree), 2)
  assert.match(text(tree), /Global knowledge base1/)
  assert.match(text(tree), /Always run the test suite/)
  assert.match(text(tree), /Keep the board accurate/)
  assert.doesNotMatch(text(tree), /Run npm test\./)
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-expanded'] === false &&
    text(node).includes('board-memory')).props.onClick()
  tree = board.render()
  assert.match(text(tree), /Run npm test\./)

  tree = search('shared')
  assert.equal(cardCount(tree), 1)
  assert.match(text(tree), /shared-memory/)
  assert.doesNotMatch(text(tree), /board-memory/)

  tree = search('zzz')
  assert.equal(cardCount(tree), 0)
  assert.match(text(tree), /No memory content matches the search/)
  assert.equal(deleteLabels(tree).length, 0)

  // Clearing the query restores the already-loaded view without another read.
  tree = search('')
  assert.equal(cardCount(tree), 6)
  assert.match(text(tree), /Prefers terse/)
  assert.match(text(tree), /Keep the board accurate/)
  assert.match(text(tree), /Global knowledge base2/)
  assert.match(text(tree), /Project knowledge base1/)
  assert.equal(requests.filter(request => request.path.startsWith('/superagent-lite/memory')).length, 1)
  board.dispose()
})

test('the memory tab filters by content type, collapses cards and expands every folded entry', async () => {
  const longProfile = 'Prefers terse reports. '.repeat(12)
  const longKnowledge = 'Keep the feedback loop short. '.repeat(8)
  const view = {
    global: { userProfile: longProfile },
    project: { projectRoot: '/one', responsibilities: 'Keep the board accurate.', positioning: '' },
    knowledge: {
      global: [
        {
          id: '7', text: 'Always run the test suite.',
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        },
        {
          id: '8', text: longKnowledge,
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
      project: [{
        id: '9', text: 'This project keeps its notes in the board.',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      }],
    },
    skills: {
      global: [{ name: 'shared-memory', description: 'Inspect the repository first.', content: 'Read AGENTS.md before editing.' }],
      project: [{ name: 'board-memory', description: 'Keep the board accurate.', content: 'Run npm test.' }],
    },
  }
  const board = setup({
    fetch: async path => {
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      return { ok: true, json: async () => view }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()

  const cards = current => byClass(current, 'sl-memory-card')
  const cardsOfKind = (current, kind) => cards(current).filter(card => card.props?.['data-kind'] === kind)
  const stat = (current, kind) => nodes(current).find(node => node.type === 'button' &&
    node.props?.className === 'sl-memory-stat' && node.props?.['data-kind'] === kind)
  // The overview counts saved memory fields, every skill and every knowledge entry.
  assert.equal(text(stat(tree, 'memory')), '2/3Memory fields')
  assert.equal(text(stat(tree, 'skills')), '2Skills')
  assert.equal(text(stat(tree, 'knowledge')), '3Knowledge entries')
  assert.equal(stat(tree, 'memory').props['aria-pressed'], false)

  // A stat tile is a one-click filter over content types and toggles back.
  stat(tree, 'memory').props.onClick()
  tree = board.render()
  assert.equal(cards(tree).length, 2)
  assert.equal(cardsOfKind(tree, 'memory').length, 2)
  assert.equal(stat(tree, 'memory').props['aria-pressed'], true)
  assert.equal(stat(tree, 'memory').props['aria-label'], 'Memory fields: 2/3. Show all memory content')
  stat(tree, 'memory').props.onClick()
  tree = board.render()
  assert.equal(cards(tree).length, 6)
  stat(tree, 'skills').props.onClick()
  tree = board.render()
  assert.equal(cards(tree).length, 2)
  assert.equal(cardsOfKind(tree, 'skills').length, 2)
  assert.doesNotMatch(text(tree), /Always run the test suite/)
  stat(tree, 'skills').props.onClick()
  stat(board.render(), 'knowledge').props.onClick()
  tree = board.render()
  assert.equal(cards(tree).length, 2)
  assert.equal(cardsOfKind(tree, 'knowledge').length, 2)
  stat(tree, 'knowledge').props.onClick()
  tree = board.render()
  assert.equal(cards(tree).length, 6)

  // Each card header folds its body while keeping the title and count visible.
  assert.equal(byClass(tree, 'sl-memory-field').length, 3)
  nodes(tree).find(node => node.type === 'button' &&
    node.props?.['aria-label'] === 'Show less: Global memory').props.onClick()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-memory-field').length, 2)
  assert.match(text(tree), /Global memory1/)
  nodes(tree).find(node => node.type === 'button' &&
    node.props?.['aria-label'] === 'Show more: Global memory').props.onClick()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-memory-field').length, 3)

  // One click expands every folded memory field, skill body and long entry,
  // and one more folds them back.
  button(tree, 'Expand all').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Read AGENTS.md before editing/)
  assert.match(text(tree), /Run npm test\./)
  assert.equal(nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-field__value') && text(node).includes('Prefers terse'))
    .props.className.includes('--clamped'), false)
  assert.equal(nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-entry__text') && text(node).includes('Keep the feedback loop short.'))
    .props.className.includes('--clamped'), false)
  button(tree, 'Collapse all').props.onClick()
  tree = board.render()
  assert.doesNotMatch(text(tree), /Read AGENTS.md before editing/)
  assert.match(nodes(tree).find(node => node.type === 'p' &&
    (node.props?.className ?? '').startsWith('sl-memory-field__value') && text(node).includes('Prefers terse'))
    .props.className, /--clamped/)

  // The search box has a clear action and restores the loaded view in place.
  nodes(tree).find(node => node.type === 'input' && node.props?.type === 'search')
    .props.onChange({ target: { value: 'zzz' } })
  tree = board.render()
  assert.match(text(tree), /No memory content matches the search/)
  assert.equal(cards(tree).length, 0)
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Clear search').props.onClick()
  tree = board.render()
  assert.equal(nodes(tree).find(node => node.type === 'input' && node.props?.type === 'search').props.value, '')
  assert.equal(cards(tree).length, 6)
  board.dispose()
})

test('the memory tab shows empty skill and memory cards without a project', async () => {
  const board = setup({
    fetch: async path => {
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      return {
        ok: true,
        json: async () => ({
          global: {}, knowledge: { global: [], project: [] },
          skills: { global: [], project: [] },
        }),
      }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /No task identifies a project yet/)
  assert.equal(byClass(tree, 'sl-memory-card').length, 3)
  assert.equal(byClass(tree, 'sl-memory-card').filter(card => card.props?.['data-scope'] === 'project').length, 0)
  assert.match(text(tree), /No memory-managed skills/)
  assert.match(text(tree), /No knowledge entries yet/)
  assert.match(text(tree), /Not saved/)
  const stat = kind => nodes(tree).find(node => node.type === 'button' &&
    node.props?.className === 'sl-memory-stat' && node.props?.['data-kind'] === kind)
  assert.equal(text(stat('memory')), '0/1Memory fields')
  assert.equal(text(stat('skills')), '0Skills')
  assert.equal(text(stat('knowledge')), '0Knowledge entries')
  // Filtering to skills still shows the empty card instead of "no match".
  stat('skills').props.onClick()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-memory-card').length, 1)
  assert.match(text(tree), /No memory-managed skills/)
  assert.doesNotMatch(text(tree), /No memory content matches the search/)
  board.dispose()
})

test('the memory tab reports a load failure and can retry from the same panel', async () => {
  let fail = true
  const board = setup({
    fetch: async path => {
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task()] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      return fail
        ? { ok: false }
        : {
            ok: true,
            json: async () => ({
              global: { userProfile: 'Recovered.' }, project: { responsibilities: 'R' },
              knowledge: { global: [], project: [] },
            }),
          }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /Could not load memory/)
  fail = false
  button(tree, 'Refresh').props.onClick()
  board.render()
  await flush()
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /Recovered/)
  board.dispose()
})

test('deletes saved memory, skills and knowledge in place after confirmation', async () => {
  const requests = []
  const view = {
    global: { userProfile: 'Delete this profile.' },
    project: { projectRoot: '/one', responsibilities: 'Delete this responsibility.', positioning: 'Keep positioning.' },
    knowledge: {
      global: [{
        id: '1', text: 'Delete this knowledge.',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      }],
      project: [{
        id: '1', text: 'Delete this project knowledge.',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
      }],
    },
    skills: {
      global: [{ name: 'superagent-shared-memory', description: 'Shared inspection guidance.', content: 'Inspect the repository first.' }],
      project: [{ name: 'superagent-project-memory', description: 'Project inspection guidance.', content: 'Run the project tests.' }],
    },
  }
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      if (options.method === 'DELETE') return { ok: true, json: async () => ({ deleted: {} }) }
      return { ok: true, json: async () => view }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  const deleteButton = label => nodes(tree).find(node => node.type === 'button' &&
    node.props?.['aria-label'] === `Delete: ${label}`)
  const confirm = async () => {
    button(board.render(), 'Delete').props.onClick()
    board.render()
    await flush()
    board.render()
    await flush()
    return board.render()
  }

  deleteButton('User profile').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Delete memory content/)
  assert.match(text(tree), /The saved memory field is cleared/)
  tree = await confirm()
  assert.doesNotMatch(text(tree), /Delete this profile/)
  assert.match(text(tree), /Memory content deleted/)

  deleteButton('Responsibilities').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Delete this responsibility\./)
  tree = await confirm()
  assert.doesNotMatch(text(tree), /Delete this responsibility/)
  assert.match(text(tree), /Keep positioning/)

  deleteButton('superagent-project-memory').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Later sessions no longer see this skill/)
  tree = await confirm()
  assert.doesNotMatch(text(tree), /Project inspection guidance/)

  const knowledgeDeleteButtons = current => nodes(current).filter(node => node.type === 'button' &&
    node.props?.['aria-label'] === 'Delete: #1')
  knowledgeDeleteButtons(tree)[0].props.onClick()
  tree = board.render()
  assert.match(text(tree), /so queries no longer return it/)
  tree = await confirm()
  assert.doesNotMatch(text(tree), /Delete this knowledge\./)
  assert.match(text(tree), /Global knowledge base0/)
  assert.match(text(tree), /Delete this project knowledge/)

  knowledgeDeleteButtons(tree)[0].props.onClick()
  tree = board.render()
  tree = await confirm()
  assert.doesNotMatch(text(tree), /Delete this project knowledge/)
  assert.match(text(tree), /Project knowledge base0/)

  const deletes = requests.filter(request => request.options.method === 'DELETE')
  assert.deepEqual(deletes.map(request => {
    const url = new URL(request.path, 'http://localhost')
    return [
      url.searchParams.get('kind'), url.searchParams.get('scope'), url.searchParams.get('field'),
      url.searchParams.get('projectRoot'), url.searchParams.get('name'), url.searchParams.get('id'),
    ]
  }), [
    ['memory', 'global', 'userProfile', null, null, null],
    ['memory', 'project', 'responsibilities', '/one', null, null],
    ['skill', 'project', null, '/one', 'superagent-project-memory', null],
    ['knowledge', 'global', null, null, null, '1'],
    ['knowledge', 'project', null, '/one', null, '1'],
  ])
  for (const request of deletes) {
    assert.equal(request.options.credentials, 'same-origin')
    assert.equal(request.options.cache, 'no-store')
  }
  // Deletes update the loaded view in place and do not reload the memory tab.
  assert.equal(requests.filter(request =>
    request.path.startsWith('/superagent-lite/memory') && request.options.method !== 'DELETE').length, 1)
  board.dispose()
})

test('keeps memory content and reports the error when a delete fails', async () => {
  const board = setup({
    fetch: async (path, options = {}) => {
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      if (options.method === 'DELETE') return { ok: false, json: async () => ({ error: 'Memory is locked' }) }
      return {
        ok: true,
        json: async () => ({
          global: { userProfile: 'Keep this profile.' }, project: { responsibilities: 'R' },
          knowledge: { global: [], project: [] },
        }),
      }
    },
    language: 'en',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, 'Memory').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  nodes(tree).find(node => node.type === 'button' && node.props?.['aria-label'] === 'Delete: User profile')
    .props.onClick()
  button(board.render(), 'Delete').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /Memory is locked/)
  assert.match(text(tree), /Keep this profile/)
  assert.doesNotMatch(text(tree), /Memory content deleted/)
  board.dispose()
})

test('groups tasks by the six statuses in the specified order', async () => {
  const statuses = ['unmerged', 'running', 'unreviewed', 'completed', 'failed', 'answer']
  const tasks = statuses.map((status, index) => task({ id: `t${index}`, title: `T ${status}`, status }))
  const board = setup({
    fetch: async () => ({ ok: true, json: async () => ({ tasks }) }),
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)),
    ['未合并1', '运行中1', '未审查1', '已完成1', '失败1', '仅回答1'])
  for (const [label, title] of [['未合并', 'T unmerged'], ['运行中', 'T running'], ['未审查', 'T unreviewed'],
    ['已完成', 'T completed'], ['失败', 'T failed'], ['仅回答', 'T answer']]) {
    filterButton(tree, label).props.onClick()
    tree = board.render()
    assert.deepEqual(byClass(tree, 'sl-task__title').map(node => text(node)), [title])
  }
  filterButton(tree, '全部').props.onClick()
  tree = board.render()
  assert.deepEqual(byClass(tree, 'sl-task__title').map(node => text(node)),
    ['T unmerged', 'T running', 'T unreviewed', 'T completed', 'T failed', 'T answer'])
  board.dispose()
})

test('reports a load error and can refresh without workspace navigation', async () => {
  let attempt = 0
  const board = setup({ fetch: async () => ++attempt === 1 ? { ok: false } : {
    ok: true, json: async () => ({ tasks: [task({ status: 'running', unconfirmed: true })] }),
  } })
  board.render()
  await flush()
  let tree = board.render()
  assert.match(text(tree), /Could not load tasks/)
  button(tree, 'Refresh').props.onClick()
  board.render()
  await flush()
  tree = board.render()
  assert.match(text(tree), /Not confirmed/)
  assert.equal(nodes(tree).find(node => text(node) === 'Worker session').type, 'span')
  board.dispose()
})

test('a queued task carries its own label and becomes running in place when a slot opens', async () => {
  const requests = []
  const scheduled = []
  const cleared = []
  const responses = [
    [task({ status: 'running', queued: true })],
    [task({ status: 'running' })],
  ]
  let loads = 0
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') {
        const tasks = responses[Math.min(loads++, responses.length - 1)]
        return { ok: true, json: async () => ({ tasks }) }
      }
      return { ok: true, json: async () => ({ settings: { maxWorkers: 1 }, limits: { maxWorkers: { min: 1, max: 16 } } }) }
    },
    timers: {
      setTimeout(callback, delay) { scheduled.push({ callback, delay }); return scheduled.length },
      clearTimeout(id) { cleared.push(id) },
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const rowOf = target => byClass(target, 'sl-task').find(row => text(row).includes('Task A'))
  assert.match(text(rowOf(tree)), /排队中/)
  assert.ok(text(tree).includes('排队中1'))
  assert.doesNotMatch(text(tree), /未确认/)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['运行中1'])
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 3000)

  await scheduled[0].callback()
  await flush()
  tree = board.render()
  assert.doesNotMatch(text(rowOf(tree)), /排队中/)
  assert.ok(text(tree).includes('排队中0'))
  assert.doesNotMatch(text(tree), /正在加载任务/)
  assert.match(text(tree), /运行中/)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['运行中1'])
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 2)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').at(-1).options.credentials, 'same-origin')
  assert.deepEqual(cleared, [1])
  board.dispose()
})

test('filters queued tasks into their own group while keeping the queued label and stop action', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'running', queued: true, workerSessionId: 'worker-a' }),
    task({ id: 'b', title: 'Task B', status: 'running', workerSessionId: 'worker-b' }),
    task({ id: 'c', title: 'Task C', status: 'unmerged', git: gitFacts() }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks' && options.method === 'POST') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'stop' })
        tasks = tasks.map(item => item.id === 'a'
          ? { ...item, status: 'failed', cancelled: true, queued: false, stoppable: false }
          : item)
        return { ok: true, json: async () => ({ stopped: 'a', status: 'cancelled', cancelled: true, updatedAt: '2026-01-02T00:00:00.000Z' }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ settings: { workerModel: null, maxWorkers: 3 } }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.ok(text(tree).includes('运行中2'))
  assert.ok(text(tree).includes('排队中1'))
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['未合并1', '运行中2'])

  filterButton(tree, '排队中').props.onClick()
  tree = board.render()
  assert.equal(filterButton(tree, '排队中').props['aria-pressed'], true)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['排队中1'])
  assert.deepEqual(byClass(tree, 'sl-task__title').map(node => text(node)), ['Task A'])
  const row = byClass(tree, 'sl-task').find(item => text(item).includes('Task A'))
  assert.match(text(row), /排队中/)
  const stopIn = target => nodes(target).find(node => node.type === 'button' && text(node) === '停止')
  assert.equal(stopIn(row).props.title, '停止 worker 并释放并发名额')

  filterButton(tree, '全部').props.onClick()
  tree = board.render()
  assert.deepEqual(byClass(tree, 'sl-task__title').map(node => text(node)), ['Task C', 'Task A', 'Task B'])
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['未合并1', '运行中2'])

  filterButton(tree, '排队中').props.onClick()
  tree = board.render()
  stopIn(byClass(tree, 'sl-task')[0]).props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /该状态下暂无任务/)
  assert.match(text(tree), /任务已停止/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks' && request.options.method === 'GET').length, 1)
  board.dispose()
})

test('opens a merge dialog, lists target branches and updates the row in place after merging', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        assert.equal(options.method, 'POST')
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'merge', target: 'release' })
        return {
          ok: true,
          json: async () => ({
            message: 'Merged a into release.',
            status: 'merged',
            updatedAt: '2026-01-02T00:00:00.000Z',
            view: {
              status: 'completed',
              git: gitFacts({ merged: true, canMerge: false, canPublish: false, canDelete: true }),
            },
          }),
        }
      }
      if (path === '/superagent-lite/git?taskId=a') {
        assert.equal(options.method, 'GET')
        return { ok: true, json: async () => detail() }
      }
      return { ok: true, json: async () => ({ tasks: [task({ git: gitFacts() })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['未合并1'])
  assert.equal(buttons(tree, '合并').length, 1)
  button(tree, '合并').props.onClick()
  await flush()
  tree = board.render()
  assert.match(text(tree), /合并到分支/)
  const target = select(tree, node => node.props.value === 'main')
  assert.ok(target)
  target.props.onChange({ target: { value: 'release' } })
  tree = board.render()
  assert.equal(select(tree, node => node.props.value === 'release').props.value, 'release')
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  button(tree, '合并').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Merged a into release/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/git').length, 1)
  // The merged row moves to completed with its refreshed Git facts, without a list reload.
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 1)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['已完成1'])
  assert.equal(byClass(tree, 'sl-task').length, 1)
  assert.equal(buttons(tree, '合并').length, 0)
  assert.equal(buttons(tree, '提交 PR').length, 0)
  assert.equal(buttons(tree, '删除分支').length, 1)
  board.dispose()
})

test('merging updates the row even when the response carries no refreshed view', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        return { ok: true, json: async () => ({ message: 'Merged a into main.', status: 'merged' }) }
      }
      if (path === '/superagent-lite/git?taskId=a') return { ok: true, json: async () => detail() }
      return { ok: true, json: async () => ({ tasks: [task({ git: gitFacts() })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  button(board.render(), '合并').props.onClick()
  await flush()
  button(board.render(), '合并').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  const tree = board.render()
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 1)
  assert.match(text(tree), /Merged a into main/)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['已完成1'])
  assert.equal(buttons(tree, '合并').length, 0)
  assert.equal(buttons(tree, '删除分支').length, 1)
  board.dispose()
})

test('the merge dialog refuses to submit without a target branch', async () => {
  const board = setup({
    fetch: async path => path.startsWith('/superagent-lite/git?taskId=')
      ? { ok: true, json: async () => detail({ branches: [] }) }
      : { ok: true, json: async () => ({ tasks: [task({ git: gitFacts() })] }) },
    language: 'en',
  })
  board.render()
  await flush()
  button(board.render(), 'Merge').props.onClick()
  await flush()
  const tree = board.render()
  assert.match(text(tree), /No merge target is available/)
  assert.equal(button(tree, 'Merge').props.disabled, true)
  board.dispose()
})

test('opens a publish dialog with the gh account and posts the chosen remote', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'publish', remote: 'origin' })
        return { ok: true, json: async () => ({ message: 'Published the reviewed commit as pull request 7.' }) }
      }
      if (path === '/superagent-lite/git?taskId=a') return { ok: true, json: async () => detail() }
      return { ok: true, json: async () => ({ tasks: [task({ git: gitFacts() })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  button(board.render(), '提交 PR').props.onClick()
  await flush()
  let tree = board.render()
  assert.match(text(tree), /提交仓库/)
  assert.match(text(tree), /origin \(owner\/repo\)/)
  button(tree, '提交').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  assert.match(text(board.render()), /Published the reviewed commit/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/git').length, 1)
  board.dispose()
})

test('a publish dialog without a gh account explains the requirement and cannot submit', async () => {
  const board = setup({
    fetch: async path => path.startsWith('/superagent-lite/git?taskId=')
      ? { ok: true, json: async () => detail({ gh: { ok: false, error: 'You are not logged into any GitHub hosts.' } }) }
      : { ok: true, json: async () => ({ tasks: [task({ git: gitFacts() })] }) },
    language: 'zh',
  })
  board.render()
  await flush()
  button(board.render(), '提交 PR').props.onClick()
  await flush()
  const tree = board.render()
  assert.match(text(tree), /需要 gh 账号/)
  assert.match(text(tree), /not logged into any GitHub hosts/)
  assert.equal(button(tree, '提交').props.disabled, true)
  board.dispose()
})

test('starts a review from the unreviewed row and reports the verdict', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'review' })
        return { ok: true, json: async () => ({ approved: true, status: 'awaiting-merge', message: 'Review approved.' }) }
      }
      return { ok: true, json: async () => ({ tasks: [task({
        status: 'unreviewed',
        git: gitFacts({ reviewed: false, canMerge: false, canPublish: false, canReview: true, reviewReason: undefined }),
      })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  button(board.render(), '审查').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  assert.match(text(board.render()), /审查已通过/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/git').length, 1)
  board.dispose()
})

test('deletes the worker branch from a merged row after confirmation without reloading', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'delete-branch' })
        return {
          ok: true,
          json: async () => ({
            status: 'merged',
            updatedAt: '2026-01-02T00:00:00.000Z',
            view: { status: 'completed' },
            message: 'Deleted the worker branch sl-a.',
          }),
        }
      }
      return { ok: true, json: async () => ({ tasks: [task({
        status: 'completed', git: gitFacts({ merged: true, canMerge: false, canPublish: false, canDelete: true }),
      })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  button(board.render(), '删除分支').props.onClick()
  let tree = board.render()
  assert.match(text(tree), /删除修改分支/)
  assert.match(text(tree), /已审查的提交已合并/)
  assert.match(text(tree), /sl-a/)
  // Deleting a branch confirms in place; it does not need the branch-history read.
  assert.equal(requests.filter(request => request.path.startsWith('/superagent-lite/git?')).length, 0)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Deleted the worker branch sl-a/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 1)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['已完成1'])
  assert.equal(buttons(tree, '删除分支').length, 0)
  board.dispose()
})

test('offers delete branch on an unmerged row, warns, and settles the row in place', async () => {
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/git') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'delete-branch' })
        return {
          ok: true,
          json: async () => ({
            status: 'awaiting-merge',
            updatedAt: '2026-01-02T00:00:00.000Z',
            view: { status: 'completed' },
            message: 'Deleted the worker branch sl-a for a.',
          }),
        }
      }
      return { ok: true, json: async () => ({ tasks: [task({ status: 'unmerged', git: gitFacts({ canDelete: true }) })] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['未合并1'])
  assert.equal(buttons(tree, '合并').length, 1)
  button(tree, '删除分支').props.onClick()
  tree = board.render()
  assert.match(text(tree), /尚未合并/)
  assert.match(text(tree), /丢弃该分支/)
  assert.match(text(tree), /sl-a/)
  assert.equal(requests.filter(request => request.path.startsWith('/superagent-lite/git?')).length, 0)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Deleted the worker branch sl-a/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 1)
  assert.deepEqual(byClass(tree, 'sl-group__title').map(node => text(node)), ['已完成1'])
  assert.equal(buttons(tree, '合并').length, 0)
  assert.equal(buttons(tree, '提交 PR').length, 0)
  assert.equal(buttons(tree, '删除分支').length, 0)
  board.dispose()
})

test('disables delete branch while the worker is still running and explains why', async () => {
  const reason = 'The task is still running; wait for it to finish before deleting the branch'
  const board = setup({
    fetch: async path => ({ ok: true, json: async () => path === '/superagent-lite/tasks'
      ? { tasks: [task({ status: 'running', git: gitFacts({ canDelete: false, deleteReason: reason }) })] }
      : { records: [] } }),
    language: 'en',
  })
  board.render()
  await flush()
  const deleteBranch = button(board.render(), 'Delete branch')
  assert.equal(deleteBranch.props.disabled, true)
  assert.equal(deleteBranch.props.title, reason)
  board.dispose()
})

test('offers delete branch on every row that still has a worker branch', async () => {
  const rows = ['unmerged', 'unreviewed', 'completed', 'failed'].map((status, index) => task({
    id: String(index), title: `Task ${status}`, status,
    git: gitFacts({
      canDelete: true, merged: status === 'completed', reviewed: status !== 'unreviewed',
      canMerge: false, canPublish: false, canReview: false,
    }),
  }))
  rows.push(task({
    id: 'running', title: 'Task running', status: 'running',
    git: gitFacts({ canDelete: false, deleteReason: 'The task is still running' }),
  }))
  const board = setup({
    fetch: async () => ({ ok: true, json: async () => ({ tasks: rows }) }),
    language: 'en',
  })
  board.render()
  await flush()
  const buttonsOnRows = buttons(board.render(), 'Delete branch')
  assert.equal(buttonsOnRows.length, 5)
  assert.equal(buttonsOnRows.filter(node => node.props.disabled).length, 1)
  board.dispose()
})

test('deletes a task after confirmation and allows deleting a running worker', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'answer', mode: 'report', workerSessionId: 'worker-a' }),
    task({ id: 'b', title: 'Task B', status: 'running', workerSessionId: 'worker-b' }),
    task({ id: 'c', title: 'Task C', status: 'running', workerSessionId: 'worker-c', unconfirmed: true }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        assert.equal(path, '/superagent-lite/tasks?taskId=a')
        tasks = tasks.filter(item => item.id !== 'a')
        return { ok: true, json: async () => ({ deleted: 'a' }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const rowFor = title => byClass(tree, 'sl-task').find(row => text(row).includes(title))
  const deleteIn = row => nodes(row).find(node => node.type === 'button' && text(node) === '删除任务')
  const runningDelete = deleteIn(rowFor('Task B'))
  assert.equal(runningDelete.props.disabled, false)
  assert.equal(deleteIn(rowFor('Task C')).props.disabled, false)
  deleteIn(rowFor('Task A')).props.onClick()
  tree = board.render()
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  assert.match(text(tree), /运行中或排队中的 worker 会先被停止/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /操作已完成/)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks' && request.options.method === 'GET').length, 1)
  const deletion = requests.find(request => request.options.method === 'DELETE')
  assert.equal(deletion.path, '/superagent-lite/tasks?taskId=a')
  assert.equal(deletion.options.credentials, 'same-origin')
  board.dispose()
})

test('stops a running or queued task in place without reloading the task list', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'running', queued: true, workerSessionId: 'worker-a' }),
    task({ id: 'b', title: 'Task B', status: 'running', workerSessionId: 'worker-b' }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks' && options.method === 'POST') {
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'stop' })
        tasks = tasks.map(item => item.id === 'a'
          ? { ...item, status: 'failed', cancelled: true, queued: false, stoppable: false }
          : item)
        return { ok: true, json: async () => ({ stopped: 'a', status: 'cancelled', cancelled: true, updatedAt: '2026-01-02T00:00:00.000Z' }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ settings: { workerModel: null, maxWorkers: 3 } }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const rowFor = title => byClass(tree, 'sl-task').find(row => text(row).includes(title))
  const stopIn = row => nodes(row).find(node => node.type === 'button' && text(node) === '停止')
  assert.ok(stopIn(rowFor('Task A')))
  assert.ok(stopIn(rowFor('Task B')))
  assert.match(text(rowFor('Task A')), /排队中/)

  stopIn(rowFor('Task A')).props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Task A/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /已取消/)
  assert.match(text(tree), /任务已停止/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks' && request.options.method === 'GET').length, 1)
  const stop = requests.find(request => request.options.method === 'POST')
  assert.equal(stop.path, '/superagent-lite/tasks')
  assert.equal(stop.options.credentials, 'same-origin')
  assert.equal(stop.options.headers['content-type'], 'application/json')
  board.dispose()
})

test('keeps a task and shows the host error when stopping is refused', async () => {
  const board = setup({
    fetch: async (path, options = {}) => {
      if (path === '/superagent-lite/tasks' && options.method === 'POST') {
        return { ok: false, json: async () => ({ error: 'The worker did not stop in time' }) }
      }
      if (path === '/superagent-lite/tasks') {
        return { ok: true, json: async () => ({ tasks: [task({ id: 'a', title: 'Task A', status: 'running' })] }) }
      }
      return { ok: true, json: async () => ({ settings: { workerModel: null, maxWorkers: 3 } }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const row = byClass(tree, 'sl-task').find(item => text(item).includes('Task A'))
  nodes(row).find(node => node.type === 'button' && text(node) === '停止').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Task A/)
  assert.match(text(tree), /The worker did not stop in time/)
  board.dispose()
})

test('shows the failure text and the action error returned by the host', async () => {
  let posted = false
  const board = setup({
    fetch: async (path, options = {}) => {
      if (path === '/superagent-lite/git') {
        posted = true
        assert.deepEqual(JSON.parse(options.body), { taskId: 'a', action: 'merge', target: 'main' })
        return { ok: false, json: async () => ({ error: 'Merge would conflict' }) }
      }
      if (path === '/superagent-lite/git?taskId=a') return { ok: true, json: async () => detail() }
      return { ok: true, json: async () => ({ tasks: [task({ failure: 'turn failed', git: gitFacts() })] }) }
    },
    language: 'en',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.match(text(tree), /Failure: turn failed/)
  button(tree, 'Merge').props.onClick()
  await flush()
  button(board.render(), 'Merge').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /Merge would conflict/)
  assert.equal(posted, true)
  board.dispose()
})

test('selects several tasks and deletes them in one confirmed batch', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'answer', mode: 'report', workerSessionId: 'worker-a' }),
    task({ id: 'b', title: 'Task B', status: 'running', workerSessionId: 'worker-b' }),
    task({ id: 'c', title: 'Task C', status: 'failed' }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        const removed = new URL(path, 'http://localhost').searchParams.get('taskId')
        tasks = tasks.filter(item => item.id !== removed)
        return { ok: true, json: async () => ({ deleted: removed }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const rowFor = title => byClass(tree, 'sl-task').find(row => text(row).includes(title))
  const checkIn = row => nodes(row).find(node => node.type === 'input' && node.props.type === 'checkbox')
  const runningCheck = checkIn(rowFor('Task B'))
  assert.equal(runningCheck.props.disabled, false)
  assert.equal(runningCheck.props.title, undefined)
  checkIn(rowFor('Task A')).props.onChange()
  checkIn(rowFor('Task C')).props.onChange()
  tree = board.render()
  assert.match(text(tree), /已选择 2/)
  button(tree, '删除所选').props.onClick()
  tree = board.render()
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  assert.match(text(tree), /删除所选任务/)
  assert.match(text(tree), /已选择 2/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.doesNotMatch(text(tree), /Task C/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /所选任务已删除/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)
  assert.deepEqual(requests.filter(request => request.options.method === 'DELETE')
    .map(request => request.path).sort(),
  ['/superagent-lite/tasks?taskId=a', '/superagent-lite/tasks?taskId=c'])
  board.dispose()
})

test('keeps failed task selections for retry and shows the host error', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'answer', mode: 'report' }),
    task({ id: 'b', title: 'Task B', status: 'answer', mode: 'report' }),
  ]
  let rejectB = true
  const board = setup({
    fetch: async (path, options = {}) => {
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        const removed = new URL(path, 'http://localhost').searchParams.get('taskId')
        if (removed === 'b' && rejectB) {
          rejectB = false
          return { ok: false, json: async () => ({ error: 'The worker is still running' }) }
        }
        tasks = tasks.filter(item => item.id !== removed)
        return { ok: true, json: async () => ({ deleted: removed }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  const rowFor = title => byClass(tree, 'sl-task').find(row => text(row).includes(title))
  const checkIn = row => nodes(row).find(node => node.type === 'input' && node.props.type === 'checkbox')
  checkIn(rowFor('Task A')).props.onChange()
  checkIn(rowFor('Task B')).props.onChange()
  tree = board.render()
  button(tree, '删除所选').props.onClick()
  tree = board.render()
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /The worker is still running/)
  assert.match(text(tree), /已选择 1/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  assert.equal(checkIn(rowFor('Task B')).props.checked, true)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 4; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task B/)
  assert.match(text(tree), /所选任务已删除/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)
  board.dispose()
})

test('the branches tab lists only plugin objects and deletes each kind in place', async () => {
  const requests = []
  const rows = [
    {
      projectRoot: '/one', branch: 'sl-feature', path: '/one/.agents/worktrees/sl-feature',
      task: { id: 'a', title: 'Task A', status: 'running', running: true },
      canDeleteWorktree: false, worktreeReason: 'The task is still running; stop its worker before deleting the worktree',
      canDeleteBoth: false, bothReason: 'The task is still running; stop its worker before deleting the worktree and branch',
      canDeleteBranch: false, branchReason: 'The task is still running; stop its worker before deleting the branch',
    },
    {
      projectRoot: '/one', branch: 'sl-delivered', path: '/one/.agents/worktrees/sl-delivered',
      task: { id: 'b', title: 'Task B', status: 'unmerged', running: false },
      canDeleteWorktree: true, canDeleteBoth: true,
      canDeleteBranch: false,
      branchReason: 'Delete the worktree at /one/.agents/worktrees/sl-delivered before deleting its branch',
    },
    {
      projectRoot: '/one', branch: 'sl-orphan',
      canDeleteWorktree: false, worktreeReason: 'This branch has no worktree to delete',
      canDeleteBoth: false, bothReason: 'This branch has no worktree to delete',
      canDeleteBranch: true,
    },
    {
      projectRoot: '/one', branch: 'sl-spare', path: '/one/.agents/worktrees/sl-spare',
      canDeleteWorktree: true, canDeleteBoth: true,
      canDeleteBranch: false,
      branchReason: 'Delete the worktree at /one/.agents/worktrees/sl-spare before deleting its branch',
    },
  ]
  let rejectBranchDelete = false
  let rejectBothDelete = true
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      if (path.startsWith('/superagent-lite/branches') && options.method === 'DELETE') {
        const params = new URL(path, 'http://localhost').searchParams
        if (params.get('kind') === 'worktree-and-branch') {
          assert.equal(params.get('projectRoot'), '/one')
          assert.equal(params.get('branch'), 'sl-spare')
          assert.equal(params.get('path'), '/one/.agents/worktrees/sl-spare')
          if (rejectBothDelete) {
            rejectBothDelete = false
            return { ok: false, json: async () => ({ error: 'The worker worktree has uncommitted changes; commit or remove them before deleting the branch' }) }
          }
          return {
            ok: true,
            json: async () => ({
              branch: 'sl-spare',
              path: '/one/.agents/worktrees/sl-spare',
              deleted: true,
              worktreeDeleted: true,
              branchDeleted: true,
              message: 'Deleted the worktree at /one/.agents/worktrees/sl-spare and the worker branch sl-spare.',
            }),
          }
        }
        if (params.get('kind') === 'worktree') {
          assert.equal(params.get('projectRoot'), '/one')
          assert.equal(params.get('branch'), 'sl-delivered')
          assert.equal(params.get('path'), '/one/.agents/worktrees/sl-delivered')
          return {
            ok: true,
            json: async () => ({
              branch: 'sl-delivered',
              path: '/one/.agents/worktrees/sl-delivered',
              deleted: true,
              row: {
                projectRoot: '/one', branch: 'sl-delivered',
                task: { id: 'b', title: 'Task B', status: 'unmerged', running: false },
                canDeleteWorktree: false, worktreeReason: 'This branch has no worktree to delete',
                canDeleteBranch: true,
              },
              message: 'Deleted the worktree at /one/.agents/worktrees/sl-delivered for sl-delivered.',
            }),
          }
        }
        assert.equal(params.get('branch'), 'sl-orphan')
        if (rejectBranchDelete) {
          rejectBranchDelete = false
          return { ok: false, json: async () => ({ error: 'The worker branch sl-orphan is still checked out' }) }
        }
        return { ok: true, json: async () => ({ branch: 'sl-orphan', deleted: true, message: 'Deleted the worker branch sl-orphan.' }) }
      }
      if (path === '/superagent-lite/branches') return { ok: true, json: async () => ({ branches: rows }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, '分支 / worktree').props.onClick()
  tree = board.render()
  assert.equal(tab(tree, '分支 / worktree').props['aria-selected'], true)
  assert.match(text(tree), /正在加载任务/)
  await flush()
  tree = board.render()
  assert.match(text(tree), /只显示和删除本插件创建的 worktree/)
  for (const branch of ['sl-feature', 'sl-delivered', 'sl-orphan', 'sl-spare', 'Task A', 'Task B', '无任务记录']) {
    assert.match(text(tree), new RegExp(branch))
  }
  assert.equal(byClass(tree, 'sl-task').length, 4)

  let delWorktree = buttons(tree, '删除 worktree')
  let delBoth = buttons(tree, '删除 worktree 和分支')
  const delBranch = buttons(tree, '删除分支')
  assert.deepEqual(delWorktree.map(node => node.props.disabled), [true, false, false])
  assert.match(delWorktree[0].props.title, /still running/)
  assert.deepEqual(delBoth.map(node => node.props.disabled), [true, false, false])
  assert.match(delBoth[0].props.title, /still running/)
  assert.equal(delBranch.length, 1)
  assert.equal(delBranch[0].props.disabled, false)

  // Deleting the branch without a worktree removes only that row in place.
  rejectBranchDelete = true
  delBranch[0].props.onClick()
  tree = board.render()
  assert.match(text(tree), /删除分支/)
  assert.match(text(tree), /sl-orphan/)
  button(tree, '删除').props.onClick()
  await flush()
  tree = board.render()
  assert.match(text(tree), /still checked out/)
  assert.equal(byClass(tree, 'sl-task').length, 4)
  button(tree, '删除').props.onClick()
  await flush()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-task').some(row => text(row).includes('sl-orphan')), false)
  assert.equal(byClass(tree, 'sl-task').length, 3)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)

  // The one-step action removes a worktree and its branch together, and says
  // what is lost and which state remains when Git refuses the branch delete.
  delBoth = buttons(tree, '删除 worktree 和分支')
  delBoth[2].props.onClick()
  tree = board.render()
  assert.match(text(tree), /会同时移除这个 worktree 的检出并删除对应的 worker 分支/)
  assert.match(text(tree), /尚未合并的提交会一并丢失/)
  assert.match(text(tree), /sl-spare · \/one\/\.agents\/worktrees\/sl-spare/)
  button(tree, '删除').props.onClick()
  await flush()
  tree = board.render()
  assert.match(text(tree), /uncommitted changes/)
  assert.equal(byClass(tree, 'sl-task').some(row => text(row).includes('sl-spare')), true)
  button(tree, '删除').props.onClick()
  await flush()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-task').some(row => text(row).includes('sl-spare')), false)
  assert.equal(byClass(tree, 'sl-task').length, 2)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)

  // Deleting the worktree keeps the branch row and enables its branch action.
  delWorktree = buttons(tree, '删除 worktree')
  delWorktree[1].props.onClick()
  tree = board.render()
  assert.match(text(tree), /删除 worktree/)
  assert.match(text(tree), /sl-delivered · \/one\/\.agents\/worktrees\/sl-delivered/)
  button(tree, '删除').props.onClick()
  await flush()
  tree = board.render()
  assert.equal(byClass(tree, 'sl-task').length, 2)
  const delivered = byClass(tree, 'sl-task').find(row => text(row).includes('sl-delivered'))
  assert.ok(delivered)
  assert.doesNotMatch(text(delivered), /\/one\/\.agents\/worktrees\/sl-delivered/)
  assert.match(text(delivered), /无 worktree/)
  assert.equal(buttons(tree, '删除 worktree').length, 1)
  assert.equal(buttons(tree, '删除 worktree 和分支').length, 1)
  assert.equal(buttons(tree, '删除分支')[0].props.disabled, false)
  assert.equal(requests.filter(request => request.path === '/superagent-lite/branches').length, 1)
  board.dispose()
  assert.ok(requests.filter(request => request.options.signal).every(request => request.options.signal.aborted))
})

test('one click deletes the current filter and project scope and reports refusals', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'answer', mode: 'report' }),
    task({ id: 'b', title: 'Task B', status: 'running' }),
    task({ id: 'c', title: 'Task C', status: 'answer', mode: 'report', deletable: false }),
    task({ id: 'd', title: 'Task D', projectRoot: '/two', status: 'answer', mode: 'report' }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        const removed = new URL(path, 'http://localhost').searchParams.get('taskId')
        if (removed === 'c') {
          return { ok: false, json: async () => ({ error: 'A merge or publication is in progress' }) }
        }
        tasks = tasks.filter(item => item.id !== removed)
        return { ok: true, json: async () => ({ deleted: removed }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  assert.match(text(tree), /4 条任务/)
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()

  // Selecting a status narrows both the rows and the one-click scope.
  filterButton(tree, '运行中').props.onClick()
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /1 条任务/)
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /一键删除任务/)
  assert.match(text(tree), /当前筛选「运行中」、项目范围「全部项目」/)
  assert.match(text(tree), /1 条任务/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task B/)
  assert.match(text(tree), /该状态下暂无任务/)
  assert.match(text(tree), /所选范围内的任务已删除/)
  assert.deepEqual(requests.filter(request => request.options.method === 'DELETE')
    .map(request => request.path), ['/superagent-lite/tasks?taskId=b'])

  // The All filter goes back to every task of the selected project, and the
  // project filter narrows both the rows and the one-click target.
  filterButton(tree, '全部').props.onClick()
  tree = board.render()
  select(tree, node => node.props.className === 'sl-select').props.onChange({ target: { value: '/one' } })
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task D/)
  assert.match(text(tree), /2 条任务/)
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /当前筛选「全部」、项目范围「\/one」/)
  assert.match(text(tree), /2 条任务/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /Task C/)
  assert.match(text(tree), /A merge or publication is in progress/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)

  // The refused task stays in the list after the dialog is dismissed; the
  // other project's task was never a target.
  button(tree, '取消').props.onClick()
  tree = board.render()
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 0)
  assert.match(text(tree), /Task C/)
  assert.deepEqual(requests.filter(request => request.options.method === 'DELETE')
    .map(request => request.path).sort(),
  ['/superagent-lite/tasks?taskId=a', '/superagent-lite/tasks?taskId=b', '/superagent-lite/tasks?taskId=c'])
  assert.equal(requests.filter(request => request.path === '/superagent-lite/tasks').length, 1)

  // Switching back to all projects shows both remaining tasks.
  select(tree, node => node.props.value === '/one').props.onChange({ target: { value: '' } })
  tree = board.render()
  assert.match(text(tree), /Task C/)
  assert.match(text(tree), /Task D/)
  assert.match(text(tree), /2 条任务/)
  board.dispose()
})

test('one click only deletes the unmerged tasks of the selected project when that filter is active', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'unmerged' }),
    task({ id: 'b', title: 'Task B', status: 'completed' }),
    task({ id: 'c', title: 'Task C', projectRoot: '/two', status: 'unmerged' }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        const removed = new URL(path, 'http://localhost').searchParams.get('taskId')
        tasks = tasks.filter(item => item.id !== removed)
        return { ok: true, json: async () => ({ deleted: removed }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /3 条任务/)

  // Both projects are in scope until a project is selected.
  filterButton(tree, '未合并').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Task A/)
  assert.doesNotMatch(text(tree), /Task B/)
  assert.match(text(tree), /Task C/)
  assert.match(text(tree), /2 条任务/)
  select(tree, node => node.props.className === 'sl-select').props.onChange({ target: { value: '/one' } })
  tree = board.render()
  assert.match(text(tree), /Task A/)
  assert.doesNotMatch(text(tree), /Task B/)
  assert.doesNotMatch(text(tree), /Task C/)
  assert.match(text(tree), /1 条任务/)
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /当前筛选「未合并」、项目范围「\/one」/)
  assert.match(text(tree), /1 条任务/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /所选范围内的任务已删除/)
  assert.deepEqual(requests.filter(request => request.options.method === 'DELETE')
    .map(request => request.path), ['/superagent-lite/tasks?taskId=a'])
  assert.equal(button(tree, '一键删除').props.title, '当前筛选下没有任务。')
  assert.equal(button(tree, '一键删除').props.disabled, true)

  // The completed task of the same project and the unmerged task of the
  // other project stay.
  filterButton(tree, '全部').props.onClick()
  tree = board.render()
  assert.match(text(tree), /Task B/)
  assert.doesNotMatch(text(tree), /Task C/)
  assert.match(text(tree), /1 条任务/)
  select(tree, node => node.props.value === '/one').props.onChange({ target: { value: '' } })
  tree = board.render()
  assert.match(text(tree), /Task B/)
  assert.match(text(tree), /Task C/)
  assert.match(text(tree), /2 条任务/)
  board.dispose()
})

test('one click falls back to all projects after deleting the selected project\'s last task', async () => {
  let tasks = [
    task({ id: 'a', title: 'Task A', status: 'answer', mode: 'report' }),
    task({ id: 'd', title: 'Task D', projectRoot: '/two', status: 'answer', mode: 'report' }),
  ]
  const requests = []
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path.startsWith('/superagent-lite/tasks?taskId=')) {
        assert.equal(options.method, 'DELETE')
        const removed = new URL(path, 'http://localhost').searchParams.get('taskId')
        tasks = tasks.filter(item => item.id !== removed)
        return { ok: true, json: async () => ({ deleted: removed }) }
      }
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  let tree = board.render()
  select(tree, node => node.props.className === 'sl-select').props.onChange({ target: { value: '/one' } })
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task D/)
  assert.match(text(tree), /1 条任务/)
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /1 条任务/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /Task A/)
  assert.match(text(tree), /Task D/)
  assert.equal(select(tree, node => node.props.className === 'sl-select').props.value, '')
  assert.match(text(tree), /1 条任务/)
  assert.deepEqual(requests.filter(request => request.options.method === 'DELETE')
    .map(request => request.path), ['/superagent-lite/tasks?taskId=a'])
  board.dispose()
})

test('the branches tab deletes every object of the selected project in one click and reports refusals', async () => {
  const requests = []
  const rows = [
    {
      projectRoot: '/one', branch: 'sl-feature', path: '/one/.agents/worktrees/sl-feature',
      task: { id: 'a', title: 'Task A', status: 'running', running: true },
      canDeleteWorktree: false, worktreeReason: 'The task is still running; stop its worker before deleting the worktree',
      canDeleteBoth: false, bothReason: 'The task is still running; stop its worker before deleting the worktree and branch',
      canDeleteBranch: false, branchReason: 'The task is still running; stop its worker before deleting the branch',
    },
    {
      projectRoot: '/one', branch: 'sl-delivered', path: '/one/.agents/worktrees/sl-delivered',
      task: { id: 'b', title: 'Task B', status: 'unmerged', running: false },
      canDeleteWorktree: true, canDeleteBoth: true, canDeleteBranch: false,
    },
    {
      projectRoot: '/one', branch: 'sl-orphan',
      canDeleteWorktree: false, canDeleteBoth: false, canDeleteBranch: true,
    },
    {
      projectRoot: '/one', branch: 'sl-spare', path: '/one/.agents/worktrees/sl-spare',
      canDeleteWorktree: true, canDeleteBoth: true, canDeleteBranch: false,
    },
    {
      projectRoot: '/two', branch: 'sl-other', path: '/two/.agents/worktrees/sl-other',
      task: { id: 'd', title: 'Task D', status: 'unmerged', running: false },
      canDeleteWorktree: true, canDeleteBoth: true, canDeleteBranch: false,
    },
    {
      projectRoot: '/two', branch: 'sl-other-orphan',
      canDeleteWorktree: false, canDeleteBoth: false, canDeleteBranch: true,
    },
  ]
  let rejectOrphan = true
  const board = setup({
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      if (path === '/superagent-lite/tasks') return { ok: true, json: async () => ({ tasks: [task({ projectRoot: '/one' })] }) }
      if (path === '/superagent-lite/worker-settings') return { ok: true, json: async () => ({ settings: {} }) }
      if (path.startsWith('/superagent-lite/branches') && options.method === 'DELETE') {
        const params = new URL(path, 'http://localhost').searchParams
        const branch = params.get('branch')
        if (branch === 'sl-feature') {
          assert.equal(params.get('kind'), 'worktree-and-branch')
          return { ok: false, json: async () => ({ error: 'The task is still running; stop its worker before deleting the worktree and branch' }) }
        }
        if (branch === 'sl-orphan') {
          if (rejectOrphan) {
            rejectOrphan = false
            return { ok: false, json: async () => ({ error: 'The worker branch sl-orphan is still checked out' }) }
          }
          return { ok: true, json: async () => ({ branch, deleted: true, message: 'Deleted the worker branch sl-orphan.' }) }
        }
        if (branch === 'sl-other-orphan') {
          assert.equal(params.get('kind'), 'branch')
          assert.equal(params.get('projectRoot'), '/two')
          return { ok: true, json: async () => ({ branch, deleted: true, message: 'Deleted the worker branch sl-other-orphan.' }) }
        }
        if (branch === 'sl-other') {
          assert.equal(params.get('kind'), 'worktree-and-branch')
          assert.equal(params.get('projectRoot'), '/two')
          return { ok: true, json: async () => ({ branch, path: params.get('path'), deleted: true, worktreeDeleted: true, branchDeleted: true }) }
        }
        assert.equal(params.get('kind'), 'worktree-and-branch')
        assert.ok(params.get('path'))
        return { ok: true, json: async () => ({ branch, path: params.get('path'), deleted: true, worktreeDeleted: true, branchDeleted: true }) }
      }
      if (path === '/superagent-lite/branches') return { ok: true, json: async () => ({ branches: rows }) }
      return { ok: true, json: async () => ({ records: [] }) }
    },
    language: 'zh',
  })
  board.render()
  await flush()
  board.render()
  await flush()
  let tree = board.render()
  tab(tree, '分支 / worktree').props.onClick()
  tree = board.render()
  await flush()
  tree = board.render()
  // One project is shown at a time; its objects are the one-click target,
  // including the running task that the host will refuse.
  assert.match(text(tree), /4 个对象/)
  assert.match(text(tree), /sl-feature/)
  assert.doesNotMatch(text(tree), /sl-other/)
  const projectSelect = select(tree, node => node.props.value === '/one')
  assert.deepEqual(projectSelect.children.map(node => node.props.value), ['/one', '/two'])
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /删除当前项目的全部分支和 worktree/)
  assert.match(text(tree), /当前所选项目的全部 worktree 和 worker 分支会一次全部删除/)
  assert.match(text(tree), /项目：\/one/)
  assert.match(text(tree), /4 个对象/)

  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.match(text(tree), /still checked out/)
  assert.match(text(tree), /The task is still running/)
  assert.match(text(tree), /sl-orphan/)
  assert.match(text(tree), /sl-feature/)
  assert.doesNotMatch(text(tree), /sl-delivered/)
  assert.doesNotMatch(text(tree), /sl-spare/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  assert.doesNotMatch(text(tree), /当前标签页的 worktree 和分支已删除/)

  // A retry deletes the rows that became deletable and keeps the refused one.
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /sl-orphan/)
  assert.match(text(tree), /sl-feature/)
  assert.match(text(tree), /The task is still running/)
  assert.equal(nodes(tree).filter(node => node.props?.role === 'dialog').length, 1)
  const deletes = requests.filter(request => request.options.method === 'DELETE')
  assert.equal(deletes.length, 6)
  assert.ok(deletes.every(request =>
    new URL(request.path, 'http://localhost').searchParams.get('projectRoot') === '/one'))
  assert.equal(requests.filter(request => request.path === '/superagent-lite/branches').length, 1)

  // Switching the project shows the other project's objects; the previous
  // one-click delete never touched them.
  button(tree, '取消').props.onClick()
  tree = board.render()
  select(tree, node => node.props.value === '/one').props.onChange({ target: { value: '/two' } })
  tree = board.render()
  assert.match(text(tree), /2 个对象/)
  assert.match(text(tree), /sl-other/)
  assert.doesNotMatch(text(tree), /sl-feature/)

  // Deleting the last object of a project falls back to the remaining project
  // instead of leaving the tab on an empty selection.
  button(tree, '一键删除').props.onClick()
  tree = board.render()
  assert.match(text(tree), /项目：\/two/)
  button(tree, '删除').props.onClick()
  for (let step = 0; step < 20; step += 1) {
    board.render()
    await flush()
  }
  tree = board.render()
  assert.doesNotMatch(text(tree), /sl-other/)
  assert.match(text(tree), /sl-feature/)
  assert.match(text(tree), /1 个对象/)
  board.dispose()
})

test('the settings tab lays Dream out as interval, list and mode controls over a log terminal and a manual picker', async () => {
  const requests = []
  let settings = { mode: 'blacklist', autoIntervalDays: null }
  let projects = [
    { projectRoot: '/one', listed: false },
    { projectRoot: '/two', listed: true },
  ]
  let running = []
  const log = [{
    at: '2026-12-08T00:00:00.000Z', projectRoot: '/one', trigger: 'auto', event: 'completed',
    summary: { consolidated: 4, updated: 2, deleted: 1, skipped: 1 },
  }]
  const scheduled = []
  const board = setup({
    language: 'zh',
    timers: {
      setTimeout(callback, delay) { scheduled.push({ callback, delay }); return scheduled.length },
      clearTimeout() {},
    },
    fetch: async (path, options = {}) => {
      requests.push({ path, options })
      const json = value => ({ ok: true, json: async () => value })
      if (path === '/superagent-lite/tasks') {
        return json({
          tasks: [
            task({ id: 'a', projectRoot: '/one', status: 'unmerged' }),
            task({ id: 'b', projectRoot: '/two', status: 'unmerged' }),
          ],
        })
      }
      if (path === '/superagent-lite/memory-consolidator') {
        if (options.method === 'POST') {
          const body = JSON.parse(options.body)
          if (body.action === 'run') {
            running = [body.projectRoot]
            return json({ started: true, running: true })
          }
          settings = { mode: body.mode, autoIntervalDays: body.autoIntervalDays }
          projects = body.projects
          return json({ settings, projects })
        }
        return json({
          settings,
          projects,
          running,
          log,
          limits: {
            autoIntervalDays: [null, 1, 3, 7, 14, 30],
            modes: ['blacklist', 'whitelist'],
            budgets: { knowledgeEntries: 200, projectSkills: 10 },
          },
        })
      }
      if (path === '/superagent-lite/worker-settings') {
        if (options.method === 'POST') {
          return json({
            settings: { workerModel: null, maxWorkers: 3, archiveLimitBytes: 1024 ** 3 },
            archive: { usage: { bytes: 0, entries: 0 } },
          })
        }
        return json({
          settings: { workerModel: null, maxWorkers: 3, archiveLimitBytes: 1024 ** 3 },
          limits: {
            maxWorkers: { min: 1, max: 16 },
            archiveLimitBytes: { tiers: [10485760, 104857600, 524288000, 1024 ** 3, 5 * 1024 ** 3, 10 * 1024 ** 3, null] },
          },
          archive: { usage: { bytes: 0, entries: 0 } },
        })
      }
      return json({ tasks: [] })
    },
  })
  try {
    board.render()
    await flush()
    let tree = board.render()
    tab(tree, '设置').props.onClick()
    tree = board.render()
    await flush()
    tree = board.render()
    assert.match(text(tree), /Dream/)
    assert.match(text(tree), /Dream 会按归档会话/)
    const controls = byClass(tree, 'sl-dream-controls')[0]
    assert.equal(controls.children.length, 3, 'the top row is the interval, list and mode controls')
    const interval = select(tree, node => node.props?.id === 'panel-heading-consolidation-interval')
    const mode = select(tree, node => node.props?.id === 'panel-heading-consolidation-mode')
    assert.equal(interval.props.value, '')
    assert.equal(mode.props.value, 'blacklist')
    assert.match(text(button(tree, '名单内容')), /名单内容/)

    const terminal = byClass(tree, 'sl-dream-terminal__body')[0]
    assert.equal(terminal.props.role, 'log')
    assert.match(text(terminal), /完成：候选 4 · 更新 2 · 删除 1 · 跳过 1/)
    assert.match(text(terminal), /自动/)
    assert.doesNotMatch(text(tree), /\[object Object\]/)

    button(tree, '名单内容').props.onClick()
    tree = board.render()
    const listDialog = nodes(tree).find(node => node.props?.role === 'dialog')
    assert.ok(listDialog, 'the list button opens the secondary project picker')
    const listRows = nodes(listDialog).filter(node => node.type === 'label' &&
      node.props?.className === 'sl-consolidation-picker__row')
    assert.equal(listRows.length, 2)
    const oneRow = listRows.find(row => text(row).includes('/one'))
    const oneCheck = nodes(oneRow).find(node => node.type === 'input')
    assert.equal(oneCheck.props.checked, false)
    oneCheck.props.onChange({ target: { checked: true } })
    tree = board.render()
    button(tree, '完成').props.onClick()
    tree = board.render()
    assert.equal(nodes(tree).find(node => node.props?.role === 'dialog'), undefined)

    const intervalNow = select(tree, node => node.props?.id === 'panel-heading-consolidation-interval')
    intervalNow.props.onChange({ target: { value: '7' } })
    tree = board.render()
    const modeNow = select(tree, node => node.props?.id === 'panel-heading-consolidation-mode')
    modeNow.props.onChange({ target: { value: 'whitelist' } })
    tree = board.render()

    button(tree, '手动整理项目').props.onClick()
    tree = board.render()
    const manualDialog = nodes(tree).find(node => node.props?.role === 'dialog')
    assert.ok(manualDialog, 'the manual button opens the same project picker')
    assert.match(text(manualDialog), /可多选，也可以只选一个项目立即整理/)
    button(manualDialog, '全选').props.onClick()
    tree = board.render()
    const manualDialogNow = nodes(tree).find(node => node.props?.role === 'dialog')
    assert.match(text(manualDialogNow), /已选择 2/)
    button(manualDialogNow, '立即整理').props.onClick()
    await flush()
    tree = board.render()
    assert.match(text(tree), /已开始整理 2 个项目的记忆/)
    const runs = requests.filter(request => request.path === '/superagent-lite/memory-consolidator' &&
      request.options.method === 'POST' && JSON.parse(request.options.body).action === 'run')
    assert.deepEqual(runs.map(request => JSON.parse(request.options.body).projectRoot), ['/one', '/two'])
    assert.ok(scheduled.some(entry => entry.delay === 3000), 'the panel refreshes the terminal while Dream runs')

    assert.equal(button(tree, '保存整理设置'), undefined, 'Dream uses the shared settings save button')
    button(tree, '保存').props.onClick()
    await flush()
    tree = board.render()
    assert.match(text(tree), /设置已保存/)
    assert.doesNotMatch(text(tree), /整理设置已保存/)
    const savedConfig = requests.find(request => request.path === '/superagent-lite/memory-consolidator' &&
      request.options.method === 'POST' && JSON.parse(request.options.body).mode !== undefined)
    assert.deepEqual(JSON.parse(savedConfig.options.body), {
      mode: 'whitelist',
      autoIntervalDays: 7,
      projects: [
        { projectRoot: '/one', listed: true },
        { projectRoot: '/two', listed: true },
      ],
    })
    assert.ok(requests.find(request => request.path === '/superagent-lite/worker-settings' &&
      request.options.method === 'POST'), 'the shared button also saves worker settings')
  } finally {
    board.dispose()
  }
})

test('the manual Dream picker can start a single project', async () => {
  const runs = []
  const board = setup({
    language: 'zh',
    fetch: async (path, options = {}) => {
      const json = value => ({ ok: true, json: async () => value })
      if (path === '/superagent-lite/tasks') {
        return json({ tasks: [task({ id: 'a', projectRoot: '/one', status: 'unmerged' })] })
      }
      if (path === '/superagent-lite/memory-consolidator') {
        if (options.method === 'POST') {
          runs.push(JSON.parse(options.body))
          return json({ started: true, running: true })
        }
        return json({
          settings: { mode: 'blacklist', autoIntervalDays: 1 },
          projects: [{ projectRoot: '/one', listed: false }],
          running: [],
          log: [],
          limits: { autoIntervalDays: [null, 1, 3, 7, 14, 30] },
        })
      }
      return json({
        settings: { workerModel: null, maxWorkers: 3, archiveLimitBytes: 1024 ** 3 },
        limits: { maxWorkers: { min: 1, max: 16 } },
        archive: { usage: { bytes: 0, entries: 0 } },
      })
    },
  })
  try {
    board.render()
    await flush()
    let tree = board.render()
    tab(tree, '设置').props.onClick()
    tree = board.render()
    await flush()
    tree = board.render()
    button(tree, '手动整理项目').props.onClick()
    tree = board.render()
    const dialog = nodes(tree).find(node => node.props?.role === 'dialog')
    const row = nodes(dialog).find(node => node.type === 'label' &&
      node.props?.className === 'sl-consolidation-picker__row')
    nodes(row).find(node => node.type === 'input').props.onChange({ target: { checked: true } })
    tree = board.render()
    button(tree, '立即整理').props.onClick()
    await flush()
    tree = board.render()
    assert.match(text(tree), /已开始整理 \/one 的记忆/)
    assert.deepEqual(runs, [{ action: 'run', projectRoot: '/one' }])
  } finally {
    board.dispose()
  }
})

test('shows the read-only desktop runtime diagnostic in the task panel', async () => {
  const dshDir = 'C:\\Program Files\\DSH\\resources\\app.asar\\node_modules\\@deepseek-ai\\dsh'
  const board = setup({
    fetch: async () => ({ ok: true, json: async () => ({ tasks: [], host: { readonly: true, dshDir } }) }),
    language: 'zh',
  })
  try {
    assert.match(text(board.render()), /正在加载任务/)
    await flush()
    const tree = board.render()
    assert.match(text(tree), /桌面版内置运行时只读，任务卡补丁不可用/)
    assert.match(text(tree), /app\.asar/)
    assert.equal(byClass(tree, 'sl-alert').length, 1)
    assert.equal(byClass(tree, 'sl-notice').length, 0)
  } finally {
    board.dispose()
  }
})
