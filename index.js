import { resolve } from 'node:path'
import { listTasks, readTask, taskForSession, updateTask } from './src/task-store.js'
import { stopWorker } from './src/worker-stop.js'
import { interruptWorker } from './src/worker-control.js'
import { checkLandingCommand, forgetLanding, initLanding, landingState } from './src/landing.js'
import { isReviewedHead, reviewedHead } from './src/delivery.js'
import { gitModeAdopted } from './src/git-mode.js'
import { createWorktreeTool } from './src/worktree-tool.js'
import { createBoardHandler, createGitActionHandler } from './src/board.js'
import { createReviewTool, createReviewResultTool, worktreeHead } from './src/review.js'
import { createMergeIntentTool, createMergeTool, createRevertTool } from './src/merge-tool.js'
import { runRecordedDelivery } from './src/delivery-runner.js'
import { createPullRequestTool } from './src/pull-request.js'
import { createGitManager } from './src/git-actions.js'
import { createDispatchGuard } from './src/turn-guard.js'
import { createMessageRouterTool } from './src/message-router.js'
import { assertWorkspaceUnchanged, createReportTool, reportToolName, snapshotWorkspace } from './src/report-tool.js'
import { forgetWorkerReopen, registerWorkerReopen } from './src/worker-reopen.js'
import { isReportWrite, shellWriteDenial } from './src/tmp-write.js'
import { createSettingsPanelHandler } from './src/settings-panel.js'
import { completionProjectedTasks } from './src/archive-cleanup.js'
import { createMemoryPanelHandler } from './src/memory-panel.js'
import { createMemoryConsolidator } from './src/memory-consolidator.js'
import { createMemoryConsolidatorHandler } from './src/memory-consolidator-panel.js'
import { createBranchesPanelHandler } from './src/branches-panel.js'
import { rememberProject } from './src/project-store.js'
import { createWorkerSkillCatalogGuard } from './src/skill-catalog.js'
import { pumpWorkers, reclaimStaleTasks } from './src/launch-queue.js'
import { notifyWorkerStatus, workerFailureReason } from './src/worker-status.js'
import { claimHelper, forgetHelper, registerReadOnlyGuard, registerReviewGuard } from './src/helper-guard.js'
import { reconcileHostPatches } from './src/host-patch.js'
import {
  archiveWorkerTurn, createKnowledgeGetTool, createKnowledgeQueryTool, createKnowledgeWriteTool,
  memoryAuthoredSkillNames, registerMemoryContext, registerProjectSkillProvider, runMemoryExtraction,
} from './src/memory.js'

export const inject = ['subagents', 'tools', 'worktrees', 'subprocess', 'agents', 'agentPresets', 'sandboxPolicy', 'workingDirectory', 'systemPrompt']

// Cordis reuses one context when it reloads a fiber (a config update), so a
// context counts as applied only until the previous instance tears down.
// Re-applying a still-active context must not install a second copy.
const applied = new WeakSet()

export async function apply(ctx) {
  if (applied.has(ctx)) return
  applied.add(ctx)
  // Every agent may read the global knowledge base plus the knowledge base of
  // the project it works in, so these tools belong to the app context: every
  // agent sees them, including agents whose preset does not include this plugin.
  ctx.tools.register(createKnowledgeQueryTool(ctx))
  ctx.tools.register(createKnowledgeGetTool(ctx))
  const hostPatch = await reconcileHostPatches(ctx)
  const catalogGuard = createWorkerSkillCatalogGuard(ctx, {
    authoredSkills: async agent => {
      const parent = agent.session?.header?.parentSession
      const task = await taskForSession(undefined, agent.id)
        ?? (parent === undefined ? undefined : await taskForSession(undefined, parent))
      return memoryAuthoredSkillNames(task?.projectRoot)
    },
  })
  ctx.on('agent/pre-step', catalogGuard.preStep, { prepend: true })
  const gitManager = createGitManager(ctx)
  // Archive cleanup keeps resumable Tasks. A Task that only the derived view
  // knows is merged still releases its archive, without the read path writing
  // the record; the Git view is only built when cleanup actually needs it.
  const archiveTasks = async () => {
    const records = await listTasks()
    const views = await gitManager.list(records, AbortSignal.timeout(30_000)).catch(() => undefined)
    return completionProjectedTasks(records, views)
  }
  const lifetime = new AbortController()
  const memoryConsolidator = createMemoryConsolidator(ctx, { signal: lifetime.signal })
  const registerPanels = web => {
    const connection = web.connection
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/tasks',
      handler: createBoardHandler(connection, ctx.agents, undefined, gitManager, undefined,
        (taskId, options) => stopWorker(ctx, taskId, options), hostPatch, rememberProject),
    }))
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/git',
      handler: createGitActionHandler(connection, gitManager),
    }))
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/worker-settings',
      handler: createSettingsPanelHandler(connection, {
        catalog: async () => (ctx.get?.('sessionController') ?? ctx.sessionController)?.modelCatalog?.(),
        onChange: () => pumpWorkers(ctx).catch(error => {
          ctx.logger.warn(`superagent-lite worker queue: ${error instanceof Error ? error.message : String(error)}`)
        }),
        tasks: archiveTasks,
      }),
    }))
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/memory',
      handler: createMemoryPanelHandler(connection),
    }))
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/memory-consolidator',
      handler: createMemoryConsolidatorHandler(connection, memoryConsolidator),
    }))
    web.effect(() => web.webServer.register({
      kind: 'exact', path: '/superagent-lite/branches',
      handler: createBranchesPanelHandler(connection, {
        list: signal => gitManager.branches(signal),
        removeWorktree: (target, signal) => gitManager.removeWorktree(target, signal),
        removeWorktreeAndBranch: (target, signal) => gitManager.removeWorktreeAndBranch(target, signal),
        removeBranch: (target, signal) => gitManager.removeBranch(target, signal),
      }),
    }))
  }
  // Older Hosts authenticate inside `connection.admit` itself; newer Hosts read
  // `connection.authentication` from the calling fiber, so their route handlers
  // must be registered from a context that injected that service too.
  ctx.inject(['webServer', 'connection'], web => {
    if (typeof web.connection.requestRejection === 'function') registerPanels(web)
  })
  ctx.inject(['webServer', 'connection', 'connection.authentication'], web => {
    if (typeof web.connection.requestRejection !== 'function') registerPanels(web)
  })
  const dispatchGuard = createDispatchGuard(ctx)
  const workers = new Map()
  // The last failed worker turn per live worker Session. `subagent/end` arrives
  // after the worker Session is disposed, so its ending reason has to be read
  // while the turn event is still delivered here.
  const workerFailures = new Map()
  const jobs = new Set()
  const track = job => {
    const tracked = job.catch(error => { ctx.logger.warn(String(error)) })
    jobs.add(tracked)
    void tracked.finally(() => jobs.delete(tracked))
  }
  // report_task ends a report task by delivering its report and freezes the
  // worker so it cannot keep working past the delivery. A follow-up on the
  // same task reaches the worker as the next step, so that step must lift the
  // freeze and reopen the delivered report task before its tools resolve.
  ctx.on('agent/pre-step', async ({ agent: candidate, messages }, next) => {
    const entry = workers.get(candidate.id)
    if (!entry || !messages?.some(message => message?.source?.kind === 'agent-message')) return next()
    try {
      const current = await readTask(entry.taskId)
      if (current?.status === 'completed') {
        if (current.mode !== 'report') return next()
        await updateTask(entry.taskId, latest =>
          latest.mode === 'report' && latest.status === 'completed' ? { status: 'running', failure: undefined } : {})
      } else if (current?.status === 'starting' || current?.status === 'resuming') {
        await updateTask(entry.taskId, latest =>
          latest.status === current.status ? { status: 'running', failure: undefined } : {})
      } else {
        return next()
      }
      entry.state.frozen = false
    } catch (error) {
      ctx.logger?.warn(`superagent-lite worker reopen: ${error instanceof Error ? error.message : String(error)}`)
    }
    return next()
  })

  // A plugin reload disposes the previous instance's registrations but leaves
  // its agents alive, so activation must be replayable: `apply` activates every
  // live agent, a session event recovers one it missed, and an agent whose
  // marker tool is still installed is not registered twice.
  const activating = new Map()
  const markers = new Map()
  const skipped = new Set()
  const visible = (agent, name) => typeof agent.ctx?.tools?.get === 'function' &&
    agent.ctx.tools.get(name, agent) !== undefined
  const registered = agent => {
    if (skipped.has(agent.id)) return true
    const marker = markers.get(agent.id)
    if (marker === undefined) return false
    // 0.3.0 answers `get()` from the root registry each Agent selects: a PTC
    // root only lists its `run_code` entry, so a registered binding reads as
    // absent there. Trust the marker on that registry; agent/disposed and this
    // instance's teardown clear it.
    if (typeof agent.ctx?.tools?.getAll === 'function') return true
    // A registration can disappear without this instance seeing agent/disposed,
    // so confirm the marker tool is still installed.
    return typeof agent.ctx?.tools?.get !== 'function' || visible(agent, marker)
  }

  const activateAgent = async agent => {
    const parentSession = agent.session.header.parentSession
    // A worker has a Task linked to its Session; a helper does not, and its
    // one-shot expectation was claimed at creation, so the descriptor cached
    // by claimHelper keeps it recognized after a reload.
    const task = await taskForSession(undefined, agent.id)
    if (!task || task.parentSessionId !== parentSession) {
      const helper = claimHelper(parentSession, agent.id)
      if (!helper) {
        skipped.add(agent.id)
        return
      }
      const marker = helper.kind === 'memory' || helper.kind === 'consolidator'
        ? 'knowledge_write' : 'submit_review'
      // A live helper from the previous plugin instance keeps its tools.
      if (visible(agent, marker)) {
        markers.set(agent.id, marker)
        return
      }
      if (helper.scope) {
        registerReviewGuard(agent, helper.scope)
        agent.ctx.tools.register(createReviewResultTool(agent), { when: () => true })
      } else {
        registerReadOnlyGuard(agent)
      }
      if (agent.ctx.tools.register) {
        const projectRoot = helper.projectRoot
          ?? (await taskForSession(undefined, parentSession))?.projectRoot
        if (helper.kind === 'memory' || helper.kind === 'consolidator') {
          agent.ctx.tools.register(createKnowledgeWriteTool(ctx), { when: () => true })
        }
        if (projectRoot) {
          try {
            registerProjectSkillProvider(agent.ctx, projectRoot)
          } catch (error) {
            ctx.logger.warn(`superagent-lite project skill: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      markers.set(agent.id, marker)
      return
    }
    // Re-registering a worker whose tools were dropped starts from a clean
    // slate instead of leaving stale disposers in the tracked entry.
    workers.get(agent.id)?.dispose()
    workers.delete(agent.id)
    let current = task
    if (task.status === 'starting' || task.status === 'resuming') {
      // A stop can win the race against this event; never resurrect it to running.
      try {
        current = await updateTask(task.id, latest =>
          latest.status === 'starting' || latest.status === 'resuming' ? { status: 'running', failure: undefined } : {})
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        skipped.add(agent.id)
        interruptWorker(ctx, agent.id)
        return
      }
    }
    if (current.status === 'cancelled') {
      skipped.add(agent.id)
      interruptWorker(ctx, agent.id)
      return
    }
    if (!landingState(task.id)) initLanding(task)
    const active = ['starting', 'resuming', 'running'].includes(current.status)
    const reportOnly = task.mode === 'report'
    const mergeMode = task.mode === 'merge'
    // A non-git task switches to the worktree flow once its folder becomes a
    // repository; the activation snapshot alone would keep it in the folder.
    const nonGit = () => task.git === false && !reportOnly && !gitModeAdopted(task.id)
    const state = { frozen: !active, path: task.worktree?.path }
    const projectSkill = (() => {
      try {
        return registerProjectSkillProvider(agent.ctx, task.projectRoot)
      } catch (error) {
        ctx.logger.warn(`superagent-lite project skill: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    })()
    const memory = !state.frozen
      ? await registerMemoryContext(agent.ctx, task.projectRoot).catch(error => {
        ctx.logger.warn(`superagent-lite memory context: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      : undefined
    const inCheckout = () => nonGit()
      ? ctx.workingDirectory.get(agent.session) === task.projectRoot
      : state.path !== undefined && state.path === ctx.workingDirectory.get(agent.session)
    const inspectingProject = () => state.path === undefined && ctx.workingDirectory.get(agent.session) === task.projectRoot
    const inspectionTools = new Set(['read', 'glob', 'grep', 'read_image', 'bash', 'pwsh', 'todo_write', 'skill'])
    // Knowledge reads touch nothing in the checkout, so a worker may query them
    // before create_worktree; knowledge_write stays behind the normal boundary.
    // message_router is also allowed there so a worker can report BLOCKED when
    // creating its worktree fails.
    const knowledgeReadTools = new Set(['knowledge_query', 'knowledge_get'])
    // A pull-request merge task records its repository without creating a
    // worktree; the plugin pushes the recorded target branches instead.
    const preWorktreeTools = new Set([...knowledgeReadTools, 'message_router', 'request_pull_request'])
    // External lookup reads nothing in the checkout, so a report-only task may
    // use it from anywhere while the project writes stay refused.
    const externalReadTools = new Set([
      'read_page', 'web_fetch', 'web_search', 'x_search',
      'job_output', 'job_list', 'knowledge_query', 'knowledge_get',
    ])
    const landingDenial = input => {
      if (typeof input?.command !== 'string') return undefined
      const sessionCwd = ctx.workingDirectory.get(agent.session)
      const workdir = typeof input.workdir === 'string' && typeof sessionCwd === 'string'
        ? resolve(sessionCwd, input.workdir)
        : sessionCwd
      return checkLandingCommand(input.command, landingState(task.id), workdir)
    }
    const guard = agent.ctx.tools.guard(({ name, arguments: input }) => {
      if (state.frozen) return 'This worker is frozen.'
      if (reportOnly) {
        if (name === 'bash' || name === 'pwsh') {
          const denial = landingDenial(input)
          if (denial) return denial
          const writeDenial = shellWriteDenial(input?.command, task.projectRoot, { allowOut: true })
          if (writeDenial) return `Report-only tasks may write only under ./tmp or ./out: ${writeDenial}`
        }
        if (name === 'report_task' || externalReadTools.has(name) ||
            (inspectingProject() && inspectionTools.has(name))) return
        if ((name === 'write' || name === 'edit') && isReportWrite(task.projectRoot, input?.file_path)) return
        // The knowledge base is the memory store, not the checkout, so a report
        // worker may keep reusable findings without changing project files.
        if (name === 'knowledge_write') return
        return 'Report-only tasks inspect the checkout and external sources read-only, may write only under ./tmp or ./out and to the knowledge base, and end with report_task.'
      }
      if (name !== 'create_worktree' && !preWorktreeTools.has(name) && !inCheckout()) {
        return 'Create the assigned project worktree before using any other tool.'
      }
      if (name === 'bash' || name === 'pwsh') {
        const denial = landingDenial(input)
        if (denial) return denial
      }
      return
    })
    // The Host resolves a step's tools before `agent/pre-step`, so a worker
    // reopened by a follow-up must still be admitted in that step. The guard
    // denies every call while frozen, which keeps a settled worker inert
    // without hiding the tools a reopened one needs.
    // DSH 0.3.0 removed the per-step `when` registration option: `register()`
    // takes only the definition, so a registered tool stays visible for every
    // step. Apply the condition at activation instead and re-check it when the
    // worker is reopened (a non-git task can switch to the worktree flow);
    // older Hosts still receive `when` and re-evaluate it before every step.
    const conditionalSyncs = []
    const registerConditional = (definition, when) => {
      const entry = { dispose: undefined }
      const sync = () => {
        const wanted = Boolean(when({ agent }))
        if (wanted && entry.dispose === undefined) entry.dispose = agent.ctx.tools.register(definition, { when })
        else if (!wanted && entry.dispose !== undefined) {
          entry.dispose()
          entry.dispose = undefined
        }
      }
      sync()
      conditionalSyncs.push(sync)
      return () => { entry.dispose?.() }
    }
    const checkout = registerConditional(createWorktreeTool(ctx, agent, task.id, path => { state.path = path }), () => !reportOnly && !nonGit())
    const merge = registerConditional(createMergeTool(ctx, agent, task.id), ({ agent: candidate }) => candidate === agent && mergeMode)
    const revert = registerConditional(createRevertTool(ctx, agent, task.id), ({ agent: candidate }) => candidate === agent && mergeMode)
    const requestMerge = registerConditional(createMergeIntentTool(ctx, agent, task.id), ({ agent: candidate }) => candidate === agent && mergeMode)
    const requestPullRequest = registerConditional(createPullRequestTool(ctx, agent, task.id), ({ agent: candidate }) => candidate === agent && mergeMode)
    const review = registerConditional(createReviewTool(ctx, agent, task.id), () => !reportOnly)
    let memoryAttempted = false
    const message = registerConditional(createMessageRouterTool(ctx, agent, task.id, async (_text, exec) => {
      if (memoryAttempted || task.mode !== 'change' || !inCheckout()) return undefined
      memoryAttempted = true
      try {
        // create_worktree writes the Worker branch into the Task after this
        // agent was created, so the memory request reads the current record
        // instead of the snapshot captured in agent/created.
        const current = await readTask(task.id) ?? task
        return await runMemoryExtraction(ctx, agent, {
          projectRoot: current.projectRoot, task: current,
        }, exec.signal)
      } catch (error) {
        ctx.logger.warn(`superagent-lite memory extraction: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    }), ({ agent: candidate }) => candidate === agent && !reportOnly)
    const reportSnapshot = reportOnly && task.git === false
      ? await snapshotWorkspace(task.projectRoot).catch(error => {
        ctx.logger.warn(`superagent-lite report snapshot: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      })
      : undefined
    const report = registerConditional(createReportTool(ctx, agent, task.id, () => !state.frozen, () => { state.frozen = true },
      reportSnapshot ? () => assertWorkspaceUnchanged(task.projectRoot, reportSnapshot) : undefined), () => reportOnly)
    // A report task keeps its findings in the knowledge base instead of the
    // checkout, so only that mode gets the write tool.
    const knowledgeWrite = reportOnly ? registerConditional(createKnowledgeWriteTool(ctx), () => reportOnly) : undefined
    const reopen = () => {
      state.frozen = false
      // A non-git task that became a repository must see the worktree tool
      // before its next step; the Host resolves that step's tools after this.
      for (const sync of conditionalSyncs) sync()
    }
    registerWorkerReopen(agent.id, reopen)
    workers.set(agent.id, {
      taskId: task.id, state, session: agent.session,
      dispose: () => {
        forgetWorkerReopen(agent.id, reopen)
        memory?.(); projectSkill?.(); report(); knowledgeWrite?.(); message(); review(); requestPullRequest(); requestMerge(); merge(); revert(); checkout(); guard()
      },
    })
    markers.set(agent.id, reportOnly ? reportToolName : 'message_router')
  }

  const activate = agent => {
    if (agent.session.header.origin !== 'subagent' || registered(agent)) return
    const running = activating.get(agent.id)
    if (running) return running
    const pending = activateAgent(agent).finally(() => activating.delete(agent.id))
    activating.set(agent.id, pending)
    return pending
  }

  ctx.on('agent/created', ({ agent }) => activate(agent))

  ctx.on('agent/disposed', ({ agent }) => {
    const worker = workers.get(agent.id)
    worker?.dispose()
    workers.delete(agent.id)
    markers.delete(agent.id)
    skipped.delete(agent.id)
    forgetHelper(agent.id)
    catalogGuard.forget(agent.id)
    if (worker) forgetLanding(worker.taskId)
    dispatchGuard.dispose(agent.session.id)
    if (!lifetime.signal.aborted) track(pumpWorkers(ctx))
  })

  // DSH dispatches agent/status as a scoped event with a single { agent, status }
  // payload, and the loop announces idle only after the turn/end append returns.
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle' && !lifetime.signal.aborted) dispatchGuard.onIdle(agent.session.id)
  })

  ctx.on('session/event', (session, event) => {
    dispatchGuard.onEvent(session, event)
    // An agent created before this plugin instance attached its listener never
    // receives agent/created here; recover it on its next event.
    const agent = ctx.agents.get?.(session.id)
    if (!lifetime.signal.aborted && agent?.session?.header?.origin === 'subagent' && !registered(agent)) {
      track(activate(agent))
    }
    if (event.type === 'turn/end' && !lifetime.signal.aborted && workers.get(session.id)?.session === session) {
      const failure = workerFailureReason(event.data?.reason, undefined)
      if (failure) workerFailures.set(session.id, failure)
      else workerFailures.delete(session.id)
      track(archiveWorkerTurn(session, event, undefined, archiveTasks))
    }
  })

  ctx.on('subagent/end', (info) => {
    const worker = workers.get(info.id)
    if (worker) worker.state.frozen = true
    if (lifetime.signal.aborted) return
    track((async () => {
      try {
        const failure = workerFailures.get(info.id) ?? workerFailureReason(undefined, info.stopReason)
        workerFailures.delete(info.id)
        const task = await taskForSession(undefined, info.id)
        if (!task || task.parentSessionId !== info.parentSessionId) return
        // A reviewed change task already moved to awaiting-merge when it reported;
        // that report cleared finishedAt, so this event only finalizes the record.
        const reported = task.status === 'awaiting-merge' && task.finishedAt === undefined
        if (task.status !== 'running' && !reported) return
        const publish = changes => updateTask(task.id, changes)
        // A failure has to reach the Router: the Host's settlement notice only
        // says the worker failed, and the record is what the panel shows.
        const fail = async changes => {
          const saved = await publish(changes)
          notifyWorkerStatus(ctx, saved, 'failed')
          return saved
        }
        const stopped = { stopReason: info.stopReason, finishedAt: new Date().toISOString() }
        // The delivered branch was deleted during the memory step; the read path
        // already settles that record, so only write the ending facts.
        if (reported && !task.worktree) {
          await publish({ ...stopped, failure: undefined })
          return
        }
        if (task.mode === 'report') {
          const detail = info.stopReason === 'completed'
            ? 'Report-only task ended without report_task'
            : `${failure ?? 'The worker failed before it finished'}; the report task ended without report_task`
          await fail({ ...stopped, status: 'failed', failure: detail })
          return
        }
        if (task.git === false) {
          if (info.stopReason !== 'completed') {
            await fail({ ...stopped, status: 'failed', failure: failure })
            return
          }
          await publish(task.review?.approved === true
            ? { ...stopped, status: 'completed', failure: undefined }
            : { ...stopped, status: 'review-required', failure: undefined })
          return
        }
        // A pull-request merge task records its repository and ends without a
        // worktree or its own review; the plugin verifies each target branch's
        // approved review and opens one pull request per branch.
        const pullRequestDelivery = task.mode === 'merge' && task.deliveryIntent === 'pull-request' && task.land === true
        if (info.stopReason !== 'completed') {
          await fail({ ...stopped, status: 'failed', failure: failure })
          return
        }
        if (!task.worktree && !pullRequestDelivery) {
          await fail({
            ...stopped,
            status: 'failed',
            failure: 'The worker ended without creating its assigned worktree; no changes were delivered',
          })
          return
        }
        if (reviewedHead(task) === undefined && !pullRequestDelivery) {
          await publish({ ...stopped, status: 'review-required', failure: undefined })
          return
        }
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15 * 60_000)])
        let current
        try {
          if (reviewedHead(task) !== undefined && !isReviewedHead(task, await worktreeHead(ctx, task, signal))) {
            await publish({ ...stopped, status: 'review-required', failure: undefined })
            return
          }
          current = await publish({ ...stopped, status: 'awaiting-merge', failure: undefined })
          await runRecordedDelivery(ctx, current, signal)
        } catch (error) {
          await fail({ ...stopped, status: 'delivery-blocked', failure: error.message })
        }
      } finally {
        await pumpWorkers(ctx)
      }
    })())
  })

  ctx.effect(() => async () => {
    applied.delete(ctx)
    lifetime.abort()
    memoryConsolidator.dispose()
    for (const worker of workers.values()) worker.dispose()
    workers.clear()
    await Promise.allSettled(jobs)
  }, 'superagent-lite: worker lifecycle and delivery')

  // A reload keeps the agents alive but builds a fresh instance with no
  // per-agent state, so reattach them instead of waiting for another creation
  // event.
  for (const agent of ctx.agents.list()) await activate(agent)

  // Auto consolidation is opt-in. The check runs on its own timer, independent
  // of any Router turn, and each project keeps its own last-attempt time.
  memoryConsolidator.startAuto()

  // A Host restart or a plugin reload can dispose worker Sessions without a
  // `subagent/end`, so scan the persisted records once instead of leaving them
  // unconfirmed until the next pump.
  if (!lifetime.signal.aborted) track(reclaimStaleTasks(ctx))
}
