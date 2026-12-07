import { createDispatchTool } from './src/dispatch.js'
import { createContinueTool } from './src/continue.js'
import { createWorkerStatusTool } from './src/worker-status.js'
import { createStopTool } from './src/worker-stop.js'
import { refreshGlobalMemory, registerGlobalMemoryContext } from './src/memory.js'
import { registerRouterPrompt } from './src/router-prompt.js'

export const inject = ['tools', 'subagents', 'workingDirectory', 'subprocess', 'worktrees', 'systemPrompt', 'agentPresets']

export async function apply(ctx) {
  await refreshGlobalMemory().catch(error => ctx.logger.warn(`superagent-lite global memory: ${error.message}`))
  ctx.tools.register(createDispatchTool(ctx))
  // Management tools for an already dispatched worker.
  ctx.tools.register(createContinueTool(ctx))
  ctx.tools.register(createStopTool(ctx))
  ctx.tools.register(createWorkerStatusTool(ctx))
  registerGlobalMemoryContext(ctx)
  registerRouterPrompt(ctx)
}
