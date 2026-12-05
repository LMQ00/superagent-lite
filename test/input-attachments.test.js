import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

const tmp = fileURLToPath(new URL('../tmp/', import.meta.url))
await mkdir(tmp, { recursive: true })
const root = await mkdtemp(join(tmp, 'input-attachments-'))
after(() => rm(root, { recursive: true, force: true }))

const { attachmentPathLines, collectUserAttachments, latestUserContent, taskAttachments } = await import('../src/input-attachments.js')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])

function store(paths = {}) {
  const saved = []
  return {
    saved,
    imageLimits: { maxImagesPerMessage: 20, maxMessageImageBytes: 1_000_000 },
    async saveImage(input) {
      saved.push(input)
      return {
        attachmentId: `sha256:${String(saved.length).padStart(64, '0')}`,
        mediaType: input.mediaType,
        bytes: input.data.byteLength,
        width: 1,
        height: 1,
        ...(input.name === undefined ? {} : { name: input.name }),
      }
    },
    imageHostPath(ref) {
      return paths[ref.attachmentId]
    },
    fileHostPath(ref) {
      return paths[ref.attachmentId]
    },
  }
}

function context(attachments, cwd) {
  return {
    attachments,
    workingDirectory: { get: () => cwd },
    logger: { warn() {} },
    get: name => name === 'attachments' ? attachments : undefined,
  }
}

function session(content, { after: later } = {}) {
  return {
    id: 'router',
    log: [
      { type: 'turn/start', data: {} },
      { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content } },
      ...(later === undefined ? [] : [later]),
    ],
  }
}

test('typed local paths are forwarded anywhere in the user text, with images stored as image blocks', async () => {
  const project = join(root, 'typed')
  await mkdir(project)
  const imagePath = join(project, 'diagram.png')
  const notePath = join(project, 'notes.txt')
  await writeFile(imagePath, PNG)
  await writeFile(notePath, 'notes\n')
  const attachments = store()
  const ctx = context(attachments, project)
  const router = session([{
    type: 'text',
    text: `看看 ${imagePath} 和 ${notePath}，以及 https://example.com/missing.png 和 ${join(project, 'missing.txt')}。`,
  }])

  const found = await collectUserAttachments(ctx, router, { cwd: project, projectRoot: project })
  assert.deepEqual(found.paths, [imagePath, notePath])
  assert.equal(found.images.length, 1)
  assert.equal(found.images[0].type, 'image')
  assert.equal(found.images[0].attachment.name, 'diagram.png')
  assert.equal(found.files.length, 0)
  assert.equal(attachments.saved.length, 1)
})

test('relative and quoted paths resolve against the router cwd or the target project', async () => {
  const routerDir = join(root, 'router-dir')
  const projectDir = join(root, 'project-dir')
  await mkdir(routerDir)
  await mkdir(projectDir)
  await writeFile(join(routerDir, 'notes.txt'), 'router notes\n')
  await writeFile(join(projectDir, 'target.txt'), 'target notes\n')
  const ctx = context(store(), routerDir)
  const router = session([{ type: 'text', text: 'See notes.txt and `target.txt`.' }])

  const found = await collectUserAttachments(ctx, router, { cwd: routerDir, projectRoot: projectDir })
  assert.deepEqual(found.paths, [join(routerDir, 'notes.txt'), join(projectDir, 'target.txt')])
})

test('pasted images and uploaded files keep their blocks and resolve their host paths', async () => {
  const project = join(root, 'pasted')
  await mkdir(project)
  const imageRef = { attachmentId: `sha256:${'1'.repeat(64)}`, mediaType: 'image/png', bytes: 8, width: 1, height: 1, name: 'image.png' }
  const fileRef = { attachmentId: `sha256:${'2'.repeat(64)}`, name: 'report.pdf', bytes: 20 }
  const imagePath = join(root, 'stored-image.png')
  const filePath = join(root, 'stored-report.pdf')
  const attachments = store({
    [imageRef.attachmentId]: imagePath,
    [fileRef.attachmentId]: filePath,
  })
  const ctx = context(attachments, project)
  const router = session([
    { type: 'text', text: 'Use these.' },
    { type: 'image', attachment: imageRef },
    { type: 'file', attachment: fileRef },
  ])

  const found = await collectUserAttachments(ctx, router, { cwd: project, projectRoot: project })
  assert.deepEqual(found.images, [{ type: 'image', attachment: imageRef }])
  assert.deepEqual(found.files, [{ type: 'file', attachment: fileRef }])
  assert.deepEqual(found.paths, [imagePath, filePath])
  assert.equal(attachments.saved.length, 0)
})

test('background notices and earlier turns do not contribute attachments', () => {
  const project = join(root, 'turns')
  const content = [{ type: 'text', text: 'current request' }]
  const notice = {
    type: 'user/message',
    data: {
      role: 'user',
      source: { kind: 'superagent-lite-worker-status' },
      content: [{ type: 'image', attachment: { attachmentId: `sha256:${'3'.repeat(64)}` } }],
    },
  }
  assert.deepEqual(latestUserContent(session(content, { after: notice })), content)
  assert.deepEqual(latestUserContent({ log: [
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'old' }] } },
    { type: 'turn/end', data: {} },
    { type: 'turn/start', data: {} },
  ] }), [])
  assert.deepEqual(latestUserContent({}), [])
  assert.deepEqual(latestUserContent({ log: [
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: { role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'report' }] } },
  ] }), [])
})

test('taskAttachments merges dispatch attachments with follow-up attachments', () => {
  const image = { attachmentId: `sha256:${'4'.repeat(64)}` }
  const laterImage = { attachmentId: `sha256:${'5'.repeat(64)}` }
  const file = { attachmentId: `sha256:${'6'.repeat(64)}` }
  const task = {
    images: [image],
    files: [file],
    attachmentPaths: ['/a.png'],
    followUps: [
      { text: 'first', images: [laterImage], attachmentPaths: ['/b.txt'] },
      { text: 'second', images: [image], attachmentPaths: ['/a.png'] },
    ],
  }
  const found = taskAttachments(task)
  assert.deepEqual(found.images, [image, laterImage])
  assert.deepEqual(found.files, [file])
  assert.deepEqual(found.paths, ['/a.png', '/b.txt'])
})

test('attachmentPathLines renders a section only when paths exist', () => {
  assert.equal(attachmentPathLines([]), '')
  assert.equal(attachmentPathLines(), '')
  assert.equal(
    attachmentPathLines(['/a.png', '/b.txt']),
    'Files and images sent by the user (local paths; read them when the request refers to them):\n- /a.png\n- /b.txt\n',
  )
})
