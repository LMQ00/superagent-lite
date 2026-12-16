import { taskForSession, updateTask } from './task-store.js'
import { imageBlocks, imagesParameter } from './message-images.js'

export function createMessageRouterTool(ctx, agent, taskId, onReported) {
  return {
    name: 'message_router',
    description: 'Send the router one final conclusion when the work ends, or a concrete BLOCKED report that needs a person. Do not send routine progress.\n\nInclude the outcome, checks actually run, reviewed commit when one exists, remaining risk, and any unapplied follow-up. Keep the engineering evidence complete even when the user-facing result is one sentence. Report COMPLETED only when the assigned work and applicable checks or reviews are complete. For a pull-request task, the worker assignment is complete when the repository request is recorded; the plugin checks target reviews and performs delivery after the worker ends. Do not claim a pull request is open until delivery succeeds. A branch, commit, or recorded merge request alone is not a completed result. Do not report COMPLETED while a job whose result you need runs.\n\nTo attach a local screenshot or diagram, pass its PNG/JPEG/WebP/GIF path in images; the router model must accept image input, and a path cannot be a URL or a GUI upload.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        message: { type: 'string', description: 'Final conclusion or concrete blocker: status, branch, reviewed commit when one exists, checks actually run, remaining risk, and any unapplied follow-up.' },
        images: imagesParameter,
      },
      required: ['message'],
    },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    async execute({ message, images }, exec) {
      const task = await taskForSession(taskId, agent.id)
      // A reviewed change task that already reported stays reportable for the
      // rest of its turn; only the first report delivers it.
      const reported = task?.status === 'awaiting-merge' && task.mode === 'change' && task.git !== false
      if (exec.agent !== agent || !task || (task.status !== 'running' && !reported)) throw new Error('Only the active worker for this task can message its router')
      const text = message.trim()
      if (!text || text.length > 4000) throw new Error('Message must contain 1-4000 characters')
      const imageContent = await imageBlocks(ctx, images, ctx.workingDirectory?.get(agent.session), exec.signal)
      await ctx.subagents.sendMessage(agent, task.parentSessionId, [{ type: 'text', text }, ...imageContent], { signal: exec.signal })
      // The reviewed commit is delivered to the router now. The memory step
      // that follows is post-delivery bookkeeping: the panel must show the
      // task as awaiting-merge even while that step still runs.
      if (task.mode === 'change' && task.git !== false && task.review?.approved === true) {
        await updateTask(taskId, latest => latest.status === 'running' && latest.mode === 'change' &&
          latest.git !== false && latest.review?.approved === true
          ? { status: 'awaiting-merge', finishedAt: undefined, stopReason: undefined, failure: undefined }
          : {})
      }
      await onReported?.(text, exec)
      return `Message delivered to the router for ${taskId}.`
    },
  }
}
