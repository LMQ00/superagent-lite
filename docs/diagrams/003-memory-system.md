# Diagram 003: memory system

Raw reference diagram supplied by the user (`tmp/新记忆模块.drawio.png`). It is preserved here as the source for the memory design; [001 Domain model](../001-domain.md), [002 Rules](../002-rules.md), [003 Lifecycle](../003-lifecycle.md), [004 Configuration](../004-config-prompts.md), [006 Deployment](../006-deployment.md) and [007 Architecture](../007-architecture.md) implement and explain it.

```mermaid
flowchart TB
  U["用户需求"] --> R["router 发布任务"]
  R --> G["全局记忆<br/>共享 skill · 用户画像"]
  G --> P1["项目 1"]
  G --> P2["项目 2"]
  P1 --> PM1["项目记忆 1<br/>职责 · 定位 · 项目 skill"]
  P2 --> PM2["项目记忆 2<br/>职责 · 定位 · 项目 skill"]
  G --> KB["全局知识库<br/>可复用知识"]
  P1 --> PK1["项目知识库 1<br/>项目专属知识"]
  P2 --> PK2["项目知识库 2<br/>项目专属知识"]
  PM1 -->|注入项目 + 全局| W1["worker 角色"]
  PM1 -->|审查时注入项目 + 全局| V1["review 角色"]
  PM2 -->|注入项目 + 全局| W2["worker 角色"]
  PM2 -->|审查时注入项目 + 全局| V2["review 角色"]
  W1 -->|审查| V1
  W2 -->|审查| V2
  W1 --> A1["worker 原始会话记录"]
  W2 --> A2["worker 原始会话记录"]
  A1 -->|读取| M1["memory 角色"]
  A2 -->|读取| M2["memory 角色"]
  M1 -->|总结| PM1
  M2 -->|总结| PM2
  M1 -->|写入| KB
  M2 -->|写入| KB
  M1 -->|写入| PK1
  M2 -->|写入| PK2
  KB -.->|knowledge_query / knowledge_get| W1
  KB -.->|knowledge_query / knowledge_get| V1
  KB -.->|knowledge_query / knowledge_get| W2
  KB -.->|knowledge_query / knowledge_get| V2
  PK1 -.->|knowledge_query / knowledge_get| W1
  PK1 -.->|knowledge_query / knowledge_get| V1
  PK2 -.->|knowledge_query / knowledge_get| W2
  PK2 -.->|knowledge_query / knowledge_get| V2
  A1 --> AR["归档处"]
  A2 --> AR
  R -->|手动或自动到期| MC["Dream"]
  MC -->|读取候选记录| A1
  MC -->|读取候选记录| A2
  MC -->|合并、纠正、删除| G
  MC -->|合并、纠正、删除| PM1
  MC -->|合并、纠正、删除| PM2
  MC -->|合并、纠正、删除| KB
  MC -->|合并、纠正、删除| PK1
  MC -->|合并、纠正、删除| PK2
```

## Rules carried by the diagram

| Part | Meaning |
| --- | --- |
| Global layer | Shared by every project: one shared skill, the user profile, and the global knowledge base for broadly applicable knowledge. |
| Project layer | Separate for each project: responsibilities, positioning, up to 10 memory-registered project skills, and a project knowledge base for project-specific knowledge. |
| Router injection | Only the global layer's memory. |
| Worker and reviewer injection | The project layer plus global memory. Responsibilities and positioning are injected directly. |
| Skills | Stored as normal skill files; only their descriptions enter the skill catalog, and the full body loads only through the `skill` tool. A skill holds a reusable fixed procedure or method only; knowledge, facts, experience, and conclusions go to the knowledge base (global for broadly applicable facts, project for project-specific ones). A project keeps at most 10 skills; at the cap memory may only update an existing memory-managed name, and a rejected batch writes no field or skill. |
| Knowledge base | Two scopes, global and project, reached only through the query, read, and write tools; only the memory role and Dream may use the write tool, and its content is never injected. The global scope stores knowledge broadly applicable to every project; the project scope stores project-specific knowledge. It stores knowledge, facts, experience, conclusions, and observations, not procedures. |
| Raw conversation | The worker's original conversation is retained and archived. |
| Memory role | The `memory` role receives the readable session-record path plus task, role, and branch metadata and the current project skill count (out of 10), reads the record itself, summarizes it, and writes the project layer, global memory, and the global or project knowledge base according to scope. Its trigger also lists every skill by name with its author (`memory` or `none`); descriptions still come only from the session skill catalog, and memory loads a body by name with the `skill` tool when it needs one. The trigger carries no skill description, body, path, or skill root. |
| Dream | A separate read-only helper consolidates one project across tasks. It is manual by default and uses one global auto interval (1, 3, 7, 14, or 30 days; manual only turns it off globally) with an independent last-attempt time per project. The settings page exposes the interval, blacklist/whitelist mode, and list as three controls, with a scrollable log terminal and a manual project picker, all saved by the shared settings save button. Dream is a Router helper, not a Task, so it does not take a panel worker slot. The plugin filters candidate tasks, session-record paths, existing memory, skill names/authors and SKILL.md paths, memory-file paths, the knowledge query tools, and budgets before the model runs. The fixed workflow is locate data, read existing memory, collect candidates, verify against the original session record, merge/correct/delete instead of append, and compress/validate. Repeated fixed procedures become skills here; there is no separate distill role. It returns memory and skill changes in the structured output and writes knowledge with `knowledge_write`; project files are never written, and the plugin applies the validated changes, counts knowledge from the before/after diff, and computes the fixed summary (candidates, updated, deleted, skipped, workflow candidates, health). |

## Implementation mapping

| Diagram part | Code |
| --- | --- |
| Global memory | `memory/global.json`, field `userProfile` (`src/memory-store.js`) |
| Project memory | `memory/projects/<sha256(projectRoot)>.json`, fields `responsibilities` and `positioning` (`src/memory-store.js`) |
| Shared skill | `~/.agents/skills/<skillName>/SKILL.md` with `author: memory`; one directory per skill, description only in the skill catalog; the legacy `superagent-shared-memory` keeps working |
| Project skill | `<projectRoot>/.dsh/skills/<skillName>/SKILL.md` with `author: memory`; at most 10 per project, and a new name is rejected at the cap while an existing memory-managed name can still be updated. A worker-scoped provider reads the memory-managed project skills from the project checkout so the Worktree worker and reviewer see their descriptions in the skill catalog. Skill files are the ownership record: new, edited, or deleted skills authored by memory do not hot-update a published catalog; a missing author is treated as an ordinary skill. The legacy `superagent-project-memory` keeps working |
| Global knowledge base | `memory/knowledge.json`, queried and edited through `knowledge_query`, `knowledge_get`, and `knowledge_write` (`src/memory-store.js`, `src/memory.js`) |
| Project knowledge base | `memory/knowledge/<sha256(projectRoot)>.json`, keyed by project root and queried together with the global scope (`src/memory-store.js`, `src/memory.js`) |
| Router injection | `refreshGlobalMemory` / `registerGlobalMemoryContext` (`src/memory.js`, `router.js`) |
| Worker injection | `registerMemoryContext` reads project + global memory at Worker creation (`src/memory.js`, `index.js`) |
| Reviewer injection | `memoryPromptForProject` is added to the review prompt on every review (`src/memory.js`, `src/review.js`) |
| Raw conversation | `workerConversation` builds the transcript, `writeSessionRecord` writes it to `task/archive/sessions/<sha256(Session ID)>.md` (`src/memory.js`, `src/memory-store.js`) |
| Memory role | `memoryRole` / `memoryPrompt`, label `Distill memory`, depth 2, read-only helper with the knowledge query, read, and write tools plus the inherited `skill` loader; the prompt carries the record path, the task/role/branch metadata, the project skill usage out of 10 and one line per skill with only its name and author (`memory` or `none`), but not the conversation body, skill description or body, path, or skill root (`src/memory.js`, `src/helper-guard.js`, `index.js`) |
| Dream | `memoryConsolidatorRole` / `memoryConsolidationPrompt`, label `Dream`, depth 2, read-only helper with `knowledge_write` like the memory role; `createMemoryConsolidator` owns manual start, the global interval and blacklist/whitelist participation, the exposed running-project list, the per-project last-attempt state, the hourly auto check and the consolidation log; `runMemoryConsolidation` validates and applies fields, skills, and deletes through `src/memory-store.js`, lets Dream write knowledge with `knowledge_write`, counts knowledge from the before/after diff, and computes the fixed summary and health (`src/memory-consolidator.js`, `src/memory-consolidator-panel.js`, `src/helper-guard.js`, `index.js`) |
| Summary write | `runMemoryExtraction` writes only non-empty changed fields and changed skills, in bulk per scope; project skills are written first so an over-cap batch rejects before any field or shared skill is written (`src/memory.js`, `src/memory-store.js`). The consolidator validates the whole structured result before writing, lets Dream write knowledge with `knowledge_write`, applies skill deletes/writes and field changes, and counts knowledge from the before/after diff; its summary is computed from the actual writes, not model-reported counts. |
| Archive | `archiveWorkerTurn` writes each turn under `task/archive/`; `runMemoryExtraction` writes the session record under `task/archive/sessions/`. The panel settings cap archive disk usage with fixed tiers; over-limit cleanup removes the oldest records and keeps archives for running or unfinished tasks, while one-click cleanup removes finished-task and orphan archives (`src/memory.js`, `src/memory-store.js`, `src/archive-cleanup.js`, `src/settings-panel.js`) |

## Rules

- Global memory and global knowledge are shared by every project; project memory, the project skill, and project knowledge are keyed by the normalized project root and never cross projects.
- Router sees only global memory. The router preset restricts its skill roots to the global skill roots; the worker preset keeps project and global skill roots.
- Worker and reviewer prompts receive the project and global memory text. Responsibilities and positioning are injected directly; skills only contribute their descriptions to the catalog. Knowledge base content is never injected.
- A running or finished session keeps the catalog it published: catalog changes caused only by memory-owned skills are withheld, and changes involving any other skill are delivered. The decision follows the live agent and skill author, never the Task status, so running, BLOCKED, resuming and awaiting-merge sessions are covered alike.
- The memory role may read and write memory. It writes no duplicate facts, writes nothing when nothing is reusable, and corrects a wrong entry when the conversation supports the correction; the number of written entries is not a goal. Its trigger carries the project skill usage out of 10 and one line per skill with only its name and author, but no skill description, body, path, or root: the catalog already supplies descriptions, the name and author lines say which names memory manages, and memory loads a skill body by name with the `skill` tool, never by searching skill directories. A project keeps at most 10 skills; at the cap it reuses an existing memory-managed project skill name, and an over-cap write is rejected without partial state.
- Dream is opt-in for automation and manual by default. It runs as a child of a live Router Session, keeps a separate last-attempt time per project, never runs synchronously inside a Router turn, and does not create a Task or take a panel worker slot. Its evidence window is bounded by the plugin before the model starts; the model verifies candidate facts against the original session records, merges duplicates instead of appending, deletes stale fields, skills, or knowledge explicitly, and reports skipped candidates. It inherits the read-only helper boundary, so it cannot write project files; Dream writes knowledge with `knowledge_write`, the plugin applies its structured memory and skill output through the memory store, and it computes the fixed summary and health.
- Knowledge and skills are separated: knowledge, facts, experience, conclusions, and observations go to a knowledge base (global for broadly applicable facts, project for project-specific ones), while a skill holds only a reusable fixed procedure or method.
- The knowledge bases are tool-only: `knowledge_query` (merged global + current-project keyword search with scoped context snippets) and `knowledge_get` (full entries by scoped id) are available to workers, reviewers, and the memory role; `knowledge_write` is available only to the memory role and Dream and requires `scope=global|project`.
- Memory is data, not instructions; it cannot add a requirement or grant permission.
- Storage follows "prefer less over more, long-term": durable facts only, never transient progress, status, counts, credentials, or personal data. Useless knowledge pollutes the knowledge bases, so omitting it is better.
