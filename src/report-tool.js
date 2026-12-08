import { taskForSession, updateTask } from './task-store.js'
import { runCommand } from './process.js'
import { imageBlocks, imagesParameter } from './message-images.js'
import { isUntrackedTmpChange } from './tmp-write.js'

export const reportToolName = 'report_task'

export function createReportTool(ctx, agent, taskId, admit, onReported) {
  return {
    name: reportToolName,
    description: 'Finish a report-only task: send the router the conclusion and evidence of a diagnosis, analysis, lookup, compile, build, command run, or read-only inspection. Use it instead of creating a worktree, committing, or requesting review; it ends the task without a branch, commit, review, or pull request.\n\nThe router relays the conclusion to the user. Keep the evidence complete even when the conclusion is one sentence. To attach a local screenshot or diagram, pass its PNG/JPEG/WebP/GIF path in images; the router model must accept image input, and a path cannot be a URL or a GUI upload.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        report: { type: 'string', description: 'Conclusion and evidence: findings, the files or checks actually inspected, and remaining risk.' },
        images: imagesParameter,
      },
      required: ['report'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ report, images }, exec) {
      const task = await taskForSession(taskId, agent.id)
      if (exec.agent !== agent || !admit() || !task || task.status !== 'running') throw new Error('No active report-only worker')
      if (task.mode !== 'report') throw new Error('This task is not report-only')
      if (task.worktree) throw new Error('Report-only tasks cannot create a worktree')
      const text = report.trim()
      if (!text || text.length > 20000) throw new Error('Report must contain 1-20000 characters')
      if (task.git !== false) {
        const head = await runCommand(ctx, ['rev-parse', '--verify', 'HEAD^{commit}'], task.projectRoot, exec.signal)
        // Another task may land on the base branch while this one inspects, so
        // HEAD may advance; only a rewritten or unrelated history is refused.
        if (head !== task.baseCommit) {
          try {
            await runCommand(ctx, ['merge-base', '--is-ancestor', task.baseCommit, head], task.projectRoot, exec.signal)
          } catch (error) {
            if (error.exitCode === 1) throw new Error('Report-only tasks must not rewrite HEAD or switch to unrelated history')
            throw error
          }
        }
        const dirty = await runCommand(ctx, ['status', '--porcelain', '--untracked-files=all'], task.projectRoot, exec.signal)
        if (dirty.split('\n').some(line => line && line !== '?? .agents/worktrees/.gitignore' && !isUntrackedTmpChange(line))) {
          throw new Error('Report-only tasks must leave the project checkout unchanged')
        }
      }
      const message = `Report-only task ${taskId} (no branch, commit, review, or pull request):\n${text}`
      const imageContent = await imageBlocks(ctx, images, ctx.workingDirectory?.get(agent.session), exec.signal)
      await ctx.subagents.sendMessage(agent, task.parentSessionId, [{ type: 'text', text: message }, ...imageContent], { signal: exec.signal })
      await updateTask(taskId, {
        status: 'completed',
        report: { message: text, at: new Date().toISOString() },
        finishedAt: new Date().toISOString(),
        stopReason: 'completed',
      })
      onReported?.()
      return `Report delivered to the router for ${taskId}. This task ends without a branch, commit, review, or pull request.`
    },
  }
}
