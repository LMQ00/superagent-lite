import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { imageBlocks } from './message-images.js'

// The router input is the source of the files and images a worker must see.
// Reading the user message here keeps that forwarding out of the router's tool
// arguments: a typed path, a pasted image, or an uploaded file is handed over by
// code instead of relying on the model to restate it.
const PATH_TOKEN = /[^\s"'`<>|，。；：！？、（）【】《》\u4e00-\u9fff]+/g
const IMAGE_PATH = /\.(png|jpe?g|webp|gif)$/i
const MAX_PATH_LENGTH = 1024

function sessionEvents(session) {
  if (Array.isArray(session?.log)) return session.log
  try {
    return typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : []
  } catch {
    return []
  }
}

// Only the current turn's own user message carries this input's attachments.
// Background notices, reports, and injected reminders are user/message events
// too, but their source is not `user`.
export function latestUserContent(session) {
  const events = sessionEvents(session)
  let start = 0
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/start') {
      start = index
      break
    }
  }
  for (let index = events.length - 1; index >= start; index -= 1) {
    const event = events[index]
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    return Array.isArray(event.data.content) ? event.data.content : []
  }
  return []
}

function cleanToken(token) {
  return token
    .replace(/^[([{"'`]+/, '')
    .replace(/[)\]}"'`,.;:!?]+$/, '')
}

function pathToken(token) {
  const value = cleanToken(token)
  if (!value || value.length > MAX_PATH_LENGTH) return undefined
  if (!value.includes('/') && !value.includes('\\') && !value.includes('.')) return undefined
  if (value.startsWith('-') || value.includes('://') || value.includes('\0')) return undefined
  if (value === '.' || value === '..') return undefined
  return value
}

function candidatePaths(text) {
  const withoutFences = text.replace(/```[\s\S]*?```/g, ' ')
  return [...withoutFences.matchAll(PATH_TOKEN)]
    .map(match => pathToken(match[0]))
    .filter(value => value !== undefined)
}

function expandPath(value) {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return resolve(homedir(), value.slice(2))
  return value
}

async function existingFile(value, roots) {
  const expanded = expandPath(value)
  for (const root of roots) {
    const path = isAbsolute(expanded) ? expanded : resolve(root, expanded)
    try {
      if ((await stat(path)).isFile()) return path
    } catch {
      // The token is prose, not an existing file; keep scanning.
    }
  }
  return undefined
}

function attachmentPath(ctx, ref, kind) {
  const store = ctx.get?.('attachments') ?? ctx.attachments
  try {
    return kind === 'image' ? store?.imageHostPath?.(ref) : store?.fileHostPath?.(ref)
  } catch {
    return undefined
  }
}

function pushUnique(list, seen, value, key) {
  if (value === undefined || key === undefined || seen.has(key)) return
  seen.add(key)
  list.push(value)
}

/**
 * Collect the files and images the current user message carries: typed local
 * paths, pasted image blocks, and uploaded file blocks.
 *
 * @param ctx - plugin context, with the Host attachment store when mounted.
 * @param session - router Session whose current-turn user message is read.
 * @param options - router cwd, target project root, and cancellation.
 * @returns image blocks, file blocks, and local paths in first-seen order.
 */
export async function collectUserAttachments(ctx, session, { cwd, projectRoot, signal } = {}) {
  const roots = [cwd, projectRoot].filter(root => typeof root === 'string' && root)
  const content = latestUserContent(session)
  const images = []
  const files = []
  const paths = []
  const imageIds = new Set()
  const fileIds = new Set()
  const pathKeys = new Set()
  const text = content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')

  for (const block of content) {
    signal?.throwIfAborted()
    if (block?.type === 'image' && block.attachment && typeof block.attachment === 'object') {
      const ref = block.attachment
      pushUnique(images, imageIds, { type: 'image', attachment: ref }, ref.attachmentId)
      const path = attachmentPath(ctx, ref, 'image')
      pushUnique(paths, pathKeys, path, path)
      continue
    }
    if (block?.type === 'file' && block.attachment && typeof block.attachment === 'object') {
      const ref = block.attachment
      pushUnique(files, fileIds, { type: 'file', attachment: ref }, ref.attachmentId)
      const path = attachmentPath(ctx, ref, 'file')
      pushUnique(paths, pathKeys, path, path)
    }
  }

  for (const value of candidatePaths(text)) {
    signal?.throwIfAborted()
    const path = await existingFile(value, roots)
    if (path === undefined) continue
    pushUnique(paths, pathKeys, path, path)
    if (!IMAGE_PATH.test(path)) continue
    try {
      const blocks = await imageBlocks(ctx, [path], cwd, signal)
      for (const block of blocks) {
        pushUnique(images, imageIds, block, block.attachment.attachmentId)
      }
    } catch (error) {
      // A typed path is still forwarded as a path when the Host cannot store it
      // as an image; dropping the path would hide the file from the worker.
      ctx.logger?.warn(`superagent-lite input image: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { images, files, paths }
}

function pushRefs(list, seen, refs) {
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (!ref || typeof ref !== 'object') continue
    pushUnique(list, seen, ref, ref.attachmentId)
  }
}

/**
 * Aggregate the attachments recorded for a task: dispatch attachments plus the
 * ones added by follow-ups. Reviews read this instead of relying on the worker
 * to restate them.
 *
 * @param task - Task record with images, files, attachmentPaths, and follow-ups.
 * @returns image references, file references, and local paths in first-seen order.
 */
export function taskAttachments(task) {
  const images = []
  const files = []
  const paths = []
  const imageIds = new Set()
  const fileIds = new Set()
  const pathKeys = new Set()
  pushRefs(images, imageIds, task?.images)
  pushRefs(files, fileIds, task?.files)
  for (const path of Array.isArray(task?.attachmentPaths) ? task.attachmentPaths : []) {
    pushUnique(paths, pathKeys, path, path)
  }
  for (const followUp of Array.isArray(task?.followUps) ? task.followUps : []) {
    if (!followUp || typeof followUp !== 'object') continue
    pushRefs(images, imageIds, followUp.images)
    pushRefs(files, fileIds, followUp.files)
    for (const path of Array.isArray(followUp.attachmentPaths) ? followUp.attachmentPaths : []) {
      pushUnique(paths, pathKeys, path, path)
    }
  }
  return { images, files, paths }
}

export function attachmentPathLines(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return ''
  return [
    'Files and images sent by the user (local paths; read them when the request refers to them):',
    ...paths.map(path => `- ${path}`),
    '',
  ].join('\n')
}
