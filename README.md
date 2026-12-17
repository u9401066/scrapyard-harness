# scrapyard-harness

All-TypeScript, local-first control plane for durable coding-agent sessions. The
system combines an isolated Pi-style kernel, DSH tool scopes, event-sourced
Plan/Act orchestration, parallel verification, and versioned harness evolution:

```text
apps/chat-ui (Hugging Face Chat UI) / VS Code client
        ↓
Fastify control plane + JSON-RPC/SSE
        ↓
Plan/Act + shared tasks + scoped DSH plugins
        ↓
Pi microkernel → Explorer/Coder/Verifier worktrees → checkpoint/test evidence
        ↓
SQLite WAL + Shadow Git + continuous lease recovery + Harness² proposals
```

There is no Python runtime, native database binding, Redis, queue daemon, or
generated DTO copy. `@scrapyard/protocol` is the shared Zod contract for Server,
Client, the web frontend, and VS Code.

The [Web client](apps/chat-ui) is a modified distribution of
[Hugging Face Chat UI](https://github.com/huggingface/chat-ui) under Apache-2.0.
Its source, license, attribution and build live in this repository.
The [mobile navigation and file picker](apps/chat-ui/src/lib/orca-mobile)
adapt MIT-licensed code from [Orca](https://github.com/stablyai/orca).
Vibe Kanban informs the task board and checkpoint review.

## Monorepo

```text
apps/chat-ui/        # SvelteKit chat, pairing, task board and checkpoint review
packages/
├── protocol/        # Zod contracts: sessions, tools, JSON-RPC, OpenAI, evolution
├── kernel/          # Pi-style deterministic agent loop (<300 LoC)
├── plugins/         # DSH scoped tool bus and plugin contract
├── client/          # Typed REST client + browser/VS Code JSON-RPC client
├── server/          # Stateful control plane and all execution backends
└── vscode-client/   # Thin VS Code node: LSP, native diff, patch/terminal approval

plugins/
├── scrapyard-core/              # Agent Plugins 1.0 Skills + MCP + paginated FS
├── scrapyard-toon/              # Internal agent handoffs and tool observations
├── scrapyard-code-hygiene/      # Silent formatter/linter and anti-cheat hooks
├── scrapyard-code-search/       # Repo map, search, graph, and symbol navigation
├── scrapyard-code-mutate/       # AST-scoped atomic fuzzy patch and AST rewrite
├── scrapyard-lsp-verify/        # Diagnostic delta and compiler refactors
├── scrapyard-structural-review/ # Agent-first entity diff and merge
├── scrapyard-smart-terminal/    # Finite exec, test parser, and persistent PTY
├── scrapyard-git-workflow/      # Git forensics, conventional commits, branch landing
├── scrapyard-github/            # Opt-in GitHub issue/PR context and approval-gated PRs
├── scrapyard-goal-mode/         # Living Multi-Goal specs, option groups, specialist verifiers
└── scrapyard-reasoning-assist/  # Live reasoning watchdog, hypothesis checkpoints, SystemOne critic
```

Server modules:

```text
http/          OpenAI-compatible SSE, Fastify API, WebSocket JSON-RPC + PubSub, DeltaBus, UI projection
acp/           Thin Agent Client Protocol (ACP) JSON-RPC bridge for ACP editors
approvals/     Bidirectional interactive approval gate (pause/resume on remote approval)
goals/         Living Multi-Goal service: concurrent sub-goals, option groups, parallel verifiers
reasoning/     Live reasoning-stream watchdog, checkpoints, and Clef-Flash /v1/systemone advisor
workflow/      Plan/Act (with Repo Map context) and resume
agents/        Markdown agent registry + Explorer/Coder/Verifier scheduler
plugins/       filesystem/git/search/shell/LSP/MCP/goals/reasoning DSH implementations
git-workflow/  Session branch commits, history forensics, safe feature-branch landing
github/        Opt-in gh CLI adapter with explicit PR_PUSH_APPROVED gate
persistence/   24-hour lease scan, heartbeat, stale task recovery
model/         Incremental SSE streaming + per-role RoutedAgentModel + ModelHarnessProfiles
meta-harness.ts Trace metrics, proposal, shadow replay, verified apply
store/         SQLite WAL Event Store with transactional PubSub
```

## Internal agent messages

The built-in [scrapyard-toon plugin](plugins/scrapyard-toon) uses the
[official TOON SDK](https://github.com/toon-format/toon) to encode structured
inputs for Explorer, Coder and Verifier. A row of search results or skills
can share its column names with the other rows. Nested data may cost more
tokens. Native function arguments, verification replies and stored events
keep their existing contracts. See [format and limits](docs/agent-plugin-compatibility.md#internal-agent-messages).

## Implemented v0.9 traits

- **Complete User Control Plane (`SessionControlService` + REST + WS RPC + Open WebUI + `/monitor`):**
  every common interactive coding-agent control works across all clients:
  - **`steer` & `queue`**: immediate mid-loop steering (`POST /steer`, `/steer`)
    vs. SQLite-backed non-interrupting FIFO follow-up prompt queue (`GET/POST/DELETE /queue`, `/queue`).
  - **`pause` / `continue` / `stop`**: cooperative pause at safe step boundaries
    without discarding progress (`POST /pause`, `/pause`), resume/continue
    draining pending tasks & queued prompts (`POST /continue`, `/continue`), and
    clean abort (`POST /stop` / `/cancel`, `/stop`).
  - **`thinking level` & `more thinking`**: dynamic per-session thinking control
    (`off | low | medium | high | max` via `POST /thinking`, `/think <level>`)
    mapping to `reasoning_effort` + `chat_template_kwargs.enable_thinking` and
    live watchdog budget, plus one-click **`More Thinking +`** (`POST /thinking/more`, `/more`)
    that steps up thinking level, adds `+8,000` chars budget, and injects a deep-analysis nudge.
  - **`Answer Now` (`立刻回答`)**: `POST /answer-now` (`/now` / `/answer`) cleanly
    interrupts an in-flight reasoning stream and forces an immediate final
    response with tools disabled using current evidence.
  - **`retry` & `ultracode` & `compact` & `undo`**: reset and re-run blocked
    tasks (`POST /retry`, `/retry`), full-power **UltraCode** mode
    (`POST /ultracode`, `/ultracode` → `thorough` + Best-of-N + `max` thinking +
    4 repair rounds), manual context projection (`POST /compact`, `/compact`),
    and one-command latest Shadow Git restore (`/undo`).
- **Real-Time Reasoning & Terminal Delta Streaming (`DeltaBus`):** incremental
  Web Streams SSE parsing extracts `delta.reasoning_content` / `delta.reasoning`
  and inline `<think>...</think>` blocks token-by-token, streaming
  `reasoning.delta`, `text.delta`, `terminal.delta` (live child stdout/stderr),
  and `reasoning.assist` directly over `/v1/ws` (`stream.delta`), ACP
  (`session/update`), and `/monitor` without bloating the SQLite Event Store.
- **Reasoning Assist Plugin (`scrapyard-reasoning-assist`):** dedicated thinking-stage
  plugin for open-weight/local 26B models with a zero-latency live reasoning
  watchdog (detecting circular n-gram loops, backtracking oscillation, and
  runaway token budgets with clean early-abort & steer recovery), durable
  `reasoning.checkpoint` hypothesis records, `reasoning.critique`, and a native
  `SystemOneReasoningAdvisor` adapter for Clef-Flash `/v1/systemone`
  (`SCRAPYARD_REASONING_CRITIC_URL`).
- **3-Tier User-Level Plugins & BM25 `mcp.search_tools`:** automatically loads
  user-level Agent Plugins 1.0 from `~/.scrapyard/plugins/`
  (`SCRAPYARD_USER_PLUGIN_DIR`) alongside built-in `plugins/`, and provides
  zero-dependency BM25 tool search (`mcp.search_tools`) so small models query
  90+ tool MCP servers (such as `nsforge-mcp`, `asset-aware-mcp`, and
  `pubmed-search-mcp`) on demand without blowing up KV-cache prefixes. See
  [examples/user-plugins/README.md](examples/user-plugins/README.md).
- **Living Multi-Goal Mode & Structured Goal Option Groups (`scrapyard-goal-mode`):**
  sessions support multiple concurrent, simplified sub-goal specs
  (`POST /v1/sessions/:id/goals`) plus structured batch option groups
  (`POST /v1/sessions/:id/goals/options`, `goals.propose_options`) with
  interactive pause and 24/7 timeout auto-selection of `recommended` defaults.
  Both users (`POST /v1/sessions/:id/goals/revise`) and autonomous agents
  (`goals.propose_revision`) can add, refine, or supersede sub-goals with
  immutable audit lineage (`GOAL_CREATED`, `GOAL_REVISED`, `GOAL_SUPERSEDED`).
  Verification (`POST /v1/sessions/:id/goals/verify`) dispatches each sub-goal
  in parallel to its assigned specialist verifier agent (`verifier`,
  `test-verifier`, `security-verifier`) and turns obsolete goals
  (`staleGoal: true`) into `GOAL_REVISION_PROPOSED` events.
- **Codex-style Interactive Approval Pause/Resume & Thread/Turn/Item UI stream:**
  `InteractiveApprovalGate` suspends mid-run sensitive operations
  (`APPROVAL_REQUESTED`) and resumes cleanly when approved or rejected via REST,
  WS JSON-RPC (`approval.respond`), ACP, or the `/monitor` console
  (`APPROVAL_RESOLVED`). All `/v1/ws` events also carry a normalized
  `Thread/Turn/Item` `ui` notification projection (`projectUiNotification`).
- **Kimi-style ACP Adapter (`AcpAdapter`):** thin JSON-RPC Agent Client Protocol
  bridge (`initialize`, `session/new`, `session/goals`, `session/prompt`,
  `session/cancel`, `approval/respond`, `session/update`) enabling any
  ACP-compatible editor to drive Scrapyard remote sessions without custom
  extensions.
- **ZCode-style Model-Native Harness Profiles:** `RoutedAgentModel` supports
  per-route `harnessProfile` tuning (`maxTools`, `patchStyle`,
  `maxRepairRounds`, `compactionTriggerRatio`) so small and frontier models each
  receive their optimal tool budget, compaction threshold, and repair loop depth.
- **True closed-loop Harness² (`MetaHarness`):** trace metrics track `passRate`,
  `cacheHitRate`, `repairAttempts`, `escalations`, `compactions`, and
  `averageTokensPerRun`; verified proposals written to `scrapyard.manifest.yaml`
  (`best_of_n`, `max_repair_rounds`, `max_parallel`, `execution_profile`,
  `compaction_trigger_ratio`) are actively loaded at runtime by
  `MultiAgentScheduler` on subsequent runs.
- **24/7 concurrent & fault-tolerant automation:** `ContinuousRunner` dispatches
  multiple ready sessions concurrently (`SCRAPYARD_MAX_CONCURRENT_SESSIONS`),
  recovers expired leases, runs TTL Disk GC for stale `COMPLETED`/`FAILED`
  worktrees & terminal logs (`WORKTREE_GC`), retries transient HTTP 429/5xx
  model errors with abortable exponential backoff, and continues independent
  ready tasks even if one task becomes `BLOCKED`.
- **Pi-grade KV-cache purity & mid-loop deterministic projection:** immutable
  head+tail observation formatting, parallel read-only tool batches, SSE
  streaming (`SCRAPYARD_MODEL_STREAMING=true`), broadcast-safe mid-loop
  steering, `AbortSignal` cancellation (`POST /v1/sessions/:id/cancel`),
  deterministic doom-loop protection, and mid-loop Git/AST working-state
  projection compaction (`CONTEXT_PROJECTED`) when observation volume crosses
  `SCRAPYARD_COMPACTION_TRIGGER_CHARS`.
- **Pre-loop progressive ToolRouter & optional Reflex classifier:** keeps Coder
  to ≤8 core tools by default to protect small-model attention and KV-cache
  prefixes, activating `refactor`, `git-forensics`, `github`, `interactive-shell`,
  `goals`, or `mcp` capability bundles strictly before step 1.
- **Adaptive execution (Tier 1→2→3) & on-demand worktrees:** defaults to
  `SCRAPYARD_EXECUTION_PROFILE=adaptive` — Tier 1 runs directly in the session's
  single isolated worktree (zero extra `git worktree add`), Tier 2 performs
  closed-loop Verifier/Hook self-repair in the same worktree, and Tier 3
  automatically escalates (`ESCALATED`) to Explorer reconnaissance +
  multi-worktree Best-of-N + Entity Merge + optional `coder_strong` model route
  only when needed.
- **Atomic Session Forking, granular permissions & upgraded `/monitor`:**
  `POST /v1/sessions/:id/fork` atomically branches plan/tasks and exact Shadow
  Git state; `ToolPolicy` supports `allow`/`ask`/`deny` wildcard rules; the
  remote `/monitor` UI exposes Living Multi-Goals, Pending Interactive
  Approvals, Profile selection, Cancel, Fork, Land Branch, VS Code Sync, and
  Harness² Evolution Propose/Replay/Apply controls.
- **External certification benchmark ledger:** tracks
  [FrontierHarness Eval](https://github.com/frontier-harness-eval/eval) in
  `references/upstreams.yaml` as an external evaluation target (no benchmark
  tasks or upstream source are vendored).
- **OpenClaw-style persistence:** append-only events with instant PubSub push,
  steering queue, leases, heartbeat renewal, stale-run recovery, and continuous
  worker scans.
- **Claude Code/Cline workflow:** Plan/Act enforcement (with compact Repo Map
  injected into Plan generation), shared task board, `.scrapyard/agents/*.md`,
  parallel subagents, hooks, checkpoints, steering, and Memory Bank templates.
- **DSH:** one plugin bus with six scoped groups: filesystem, git, shell, LSP,
  MCP, and search.
- **Open WebUI:** `/v1/models`, `/v1/chat/completions`, `chat_id` binding, SSE
  chunks, `/plan`, `/act`, `/approve`, `/reject`, `/rollback`, and `/status`.
- **VS Code:** JSON-RPC attachment, task/steering controls, server-to-node
  diagnostics/references/hover, native `vscode.diff`, and modal approval for
  local patch/terminal operations.
- **Harness²:** deterministic trace metrics produce a manifest proposal; a
  separate worktree shadows/replays successful patch traces; only a verified
  proposal can be applied, and `EVOLUTION_ACCEPTED` is explicit. It never pushes
  Git automatically.
- **Portable plugins:** `plugin.json`, `skills/*/SKILL.md`, and optional
  `mcp.json` are validated by the Agent Plugins 1.0 loader. Client-owned
  agents, prompts, tools, hooks, terminal, and LSP providers stay under
  `io.scrapyard.harness/`.
- **Project instructions and skills:** `.agents/skills/`,
  `.scrapyard/skills/`, and scoped `AGENTS.md` are loaded on demand without
  changing the stable system prefix.
- **Coding intelligence & file ops:** TypeScript Repo Map/graph, ripgrep,
  ast-grep, Orama hybrid search, TypeScript LanguageService, LSP, Git co-change,
  paginated `filesystem.read_file`, bounded `filesystem.list_dir`, and
  checkpointed `filesystem.move`.
- **Coding mutation, terminal & verification:** AST-scoped fuzzy `apply_patch`,
  `ast_rewrite`, diagnostic-delta checks, safe rename, quick fix, organize-import
  edits, and structured multi-framework test summary parsing (`testSummary`).
- **Git workflow & GitHub collaboration:** `scrapyard-git-workflow` provides
  `git.log`, `git.show`, `git.blame`, `git.branch_diff`, `git.commit`, safe
  feature-branch landing, and worktree cleanup. `scrapyard-github` (disabled by
  default via `SCRAPYARD_GITHUB_ENABLED=false`) provides `github.issue_read`,
  `github.pr_checks`, and `PR_PUSH_APPROVED`-gated `github.pr_create`.
- **Code hygiene:** Biome-first silent autofix after patch, residual-error
  delta filtering, and suppression/`--no-verify` anti-cheat gates.
- **Structural review:** Verifier receives compact TS/JS entity diffs; disjoint
  candidate edits can be three-way merged at entity boundaries.
- **Task Route:** REST/Open WebUI and VS Code consume one task DAG, dependency
  status, and agent-run evidence contract.

See [Spec v0.3 coverage](docs/spec-v0.3-coverage.md) for exact implementation
boundaries and non-goals.

## Requirements

- Node.js 24 (or Node.js 22.17+)
- Git
- npm 11
- Docker for `llama-server`/Compose deployment

## Local development

```sh
npm ci
git config core.hooksPath .githooks
```

Run `npm run smoke` for a quick check independent of the index. Stage
your changes and run `git hook run pre-commit` or commit normally. The hook
runs `npm run precommit` for core smoke tests and affected checks. Install
Chromium once with `npx playwright install chromium` for browser checks.
Publish [milestone and patch releases](CONTRIBUTING.md) locally when the
work is ready. Full CI is available by manual dispatch for important changes.

Register repositories below a server-owned root:

```sh
mkdir -p repos data
git clone https://github.com/example/project.git repos/project
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
SCRAPYARD_MODEL_PROVIDER="openai" \
SCRAPYARD_MODEL_BASE_URL="https://generativelanguage.googleapis.com/v1beta/openai" \
SCRAPYARD_MODEL_NAME="<model-id>" \
SCRAPYARD_MODEL_API_KEY="$GEMINI_API_KEY" \
npm run dev
```

For local `llama-server`, leave `SCRAPYARD_MODEL_PROVIDER=auto` (or `llama-cpp`) to enable `id_slot` + `cache_prompt` slot affinity. Set `SCRAPYARD_API_TOKEN` whenever binding to a non-loopback host (`0.0.0.0`).

Open `http://127.0.0.1:8080/monitor` for the built-in live remote monitor (sessions, connected VS Code nodes, task route DAG, live event stream, and one-click sync to VS Code).

### Run the server and Web Client with a LAN model

From the repository root, install and build once. To use this project as the
first registered repository, create a server-owned clone:

```sh
npm ci
npm run build
git clone --no-local . repos/scrapyard-harness
```

Set the model API base to the URL ending in `/v1`. Use an ID returned by
`GET /v1/models` on that upstream. For example, for a LAN host with an
`agent` model:

```sh
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
SCRAPYARD_MODEL_PROVIDER=openai \
SCRAPYARD_MODEL_BASE_URL=http://llm-host:8001/v1 \
SCRAPYARD_MODEL_NAME=agent \
npm start
```

Open `http://127.0.0.1:8080/monitor`, select the repository under **New Session**,
and click **Create**. Enter an objective and click **Plan** to send it to the model.

`GET /v1/models` treats Git repositories under that root as
`scrapyard/<repo_id> (remote)`. Repository IDs are path-safe; traversal and
symlink escape are rejected.

### Install the VS Code client

Run `npm run package:vsix` at the repository root. In the VS Code Extensions
view, choose **Install from VSIX…** and select the generated
`packages/vscode-client/dist/scrapyard-vscode-client-<version>.vsix`.
Open Scrapyard in the Activity Bar and select the conversation created in
the browser. The default WebSocket endpoint is `ws://127.0.0.1:8080/v1/ws`
on the extension host. For another server, run **Scrapyard: Connect to
Harness** once. The IDE remembers the endpoint and any required credential.

## Control flow

```sh
# Create a durable PLAN session.
curl -sS -X POST http://127.0.0.1:8080/v1/sessions \
  -H 'content-type: application/json' \
  -d '{"repoId":"project"}'

# Or use the Open WebUI-compatible endpoint.
curl -sS -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{
    "model":"scrapyard/project (remote)",
    "chat_id":"phone-session",
    "stream":true,
    "messages":[{"role":"user","content":"/plan Fix the failing test"}]
  }'
```

After approval:

```text
POST /v1/sessions/:id/approval                         {"approved":true}
POST /v1/sessions/:id/act                              {"profile":"adaptive"} # fast | adaptive | thorough
GET  /v1/sessions/:id/controls                         # Inspect pause/thinking/ultracode/queue state
POST /v1/sessions/:id/pause                            {"reason":"..."} # Cooperative safe-boundary pause
POST /v1/sessions/:id/continue                         {} # Resume paused work & drain queued prompts
POST /v1/sessions/:id/stop                             # Abort in-flight execution cleanly (alias: /cancel)
POST /v1/sessions/:id/retry                            {"bumpThinking":true,"execute":true}
POST /v1/sessions/:id/answer-now                       {"note":"..."} # Interrupt thinking & force final answer
POST /v1/sessions/:id/thinking                         {"level":"high"} # off | low | medium | high | max
POST /v1/sessions/:id/thinking/more                    {"note":"..."} # Step up thinking level & +8k budget
POST /v1/sessions/:id/ultracode                        {"enabled":true} # Thorough + max thinking + Best-of-N
GET  /v1/sessions/:id/queue                            # List non-interrupting follow-up prompt queue
POST /v1/sessions/:id/queue                            {"content":"...","sourceClient":"VSCODE"}
DELETE /v1/sessions/:id/queue                          # Clear queued prompts
POST /v1/sessions/:id/compact                          # Manual deterministic working-state projection
POST /v1/sessions/:id/fork                             {"checkpointSha":"..."} # Atomic state + worktree fork
POST /v1/sessions/:id/steer                            {"content":"..."}
GET  /v1/sessions/:id/goals                            # Inspect living sub-goals
POST /v1/sessions/:id/goals                            {"goals":[{"title":"...","verifierAgent":"test-verifier"}]}
POST /v1/sessions/:id/goals/revise                     {"operations":[...],"reason":"..."}
GET  /v1/sessions/:id/goals/options                    # List structured goal option groups
POST /v1/sessions/:id/goals/options                    {"title":"...","groups":[...],"waitForSelection":false}
POST /v1/sessions/:id/goals/options/:setId/apply       {"selections":{...},"customNotes":{...}} # Batch fine-tune
POST /v1/sessions/:id/goals/verify                     {"goalIds":["..."]} # Parallel specialist verifier dispatch
GET  /v1/sessions/:id/approvals                        # List interactive approvals
POST /v1/sessions/:id/approvals/:approvalId            {"approved":true} # Resume paused agent operation
POST /v1/sessions/:id/node/sync                        # Push verified diff to attached VS Code node
GET  /v1/sessions/:id/nodes                            # Inspect attached VS Code nodes
POST /v1/sessions/:id/git/land                         {"branchName":"feat/..."}
DELETE /v1/sessions/:id/worktree                       # Reclaim completed/failed worktree
POST /v1/sessions/:id/github/approve-push              {"approved":true}
POST /v1/sessions/:id/github/pr                        {"repo":"owner/repo","title":"...","body":"..."}
POST /v1/sessions/:id/checkpoints/restore              {"checkpointSha":"..."}
POST /v1/sessions/:id/resume
POST /v1/sessions/:id/evolution/propose
POST /v1/evolution/proposals/:proposalId/replay
POST /v1/evolution/proposals/:proposalId/apply          {"approved":true}
```

The WebSocket endpoint is `/v1/ws`; the shared `@scrapyard/client` handles
client calls and server-to-client node requests.

## Deterministic guarantees

- `PLAN` cannot call mutating tools; `ACT` requires a persisted, approved Plan.
- Each Coder candidate runs in an independent worktree. Only a Verifier-approved
  candidate's diff is promoted.
- Every successful patch has pre/post Shadow Git checkpoints. Hooks and tests are
  durable evidence in the Event Store.
- Hook failure restores the candidate/session to its pre-tool checkpoint.
- A restart recovers pending `TOOL_PROPOSED` work and expired leased tasks.
- Restores append `CHECKPOINT_RESTORED`; historical events are never rewritten.
- `.env`, credentials, Git metadata, traversal, and >1 MiB patches are blocked.
- MCP tools are configured by name/URL and enforced with an explicit tool
  allowlist.
- VS Code patch and terminal node calls require a modal user decision.

## Docker Compose

Copy `.env.example`, point `SCRAPYARD_MODEL_FILE` at a local GGUF file, and put
registered repositories under `./repos`:

```sh
cp .env.example .env
docker compose up --build
```

The image runs as the non-root `node` user. `llama-server` is started with
`--no-webui --parallel 4`; `scrapyard-server` owns persistence and scheduling.

## License and public references

The repository is Apache-2.0 licensed. Large agents are **not copied or
vendored**. `references/` records the clean-room policy for studying public
projects; runtime behavior is independently implemented in TypeScript through
small contracts, adapters, deterministic tests, and project-declared agents.
Product names remain the property of their respective owners.

### Hugging Face Chat UI workspace

Build both clients and the server from the repository root. Set the model
configuration on Harness as described under Local development.

```sh
npm ci
npm run build
mkdir -p repos data
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" SCRAPYARD_DATA_DIR="$PWD/data" \
  SCRAPYARD_WEB_URL=http://127.0.0.1:3080 npm start
```

In a second terminal run `npm run start:web` and open
[the Web workspace](http://127.0.0.1:3080/workspaces). For live development use
`npm run dev:web`. See [Web setup](apps/chat-ui/README.md) for TLS and testing.

Start a conversation, attach a project later or resume a session from VS Code.
The [client MVP review](docs/client-mvp.md) maps monitor controls to both clients.
Each project session UUID is the chat ID. The board uses the same Harness API for
Plan/Act, agent runs, immutable checkpoint diffs and old/new line comments.
**Send to agent** submits one note or a selection of notes across files in
one checkpoint as a single steering message. The sidebar filters conversations
waiting for approval. Text drafts stay in memory when switching conversations.
See [tested client workflows and open gaps](docs/client-ports.md).

Set `SCRAPYARD_URL` in the frontend to the private Harness endpoint
(default `http://127.0.0.1:8080`). Set `SCRAPYARD_WEB_URL`
on the Harness server to redirect its root to the frontend. The original live
monitor remains available at `/monitor`. The frontend reads session data
through the Harness API. The same SQLite event store provides chat history for both Web and VS Code. MongoDB is unnecessary for the workspace build.

The Web workspace subscribes to authenticated server-sent events. The VS Code
extension subscribes to the same committed session events over WebSocket.
Keep both clients open to see chat messages and task progress as they arrive.
On a new browser profile, open the workspace and approve its pairing code
once in VS Code. The Web client enters the requested conversation
automatically. Device authorization survives client and service restarts.
Use **忘記此瀏覽器** to revoke the current device. A year of inactivity or
clearing the browser's site data also requires pairing again. Previous
in-memory browser logins require one new pairing when upgrading.
From a shell on the server, the equivalent approval command is
`node packages/server/dist/cli.js approve-web --database <database-path> <code>`.

With `SCRAPYARD_CONTINUOUS_ENABLED=true`, approving a plan makes its pending
tasks eligible for the server runner, including after both clients disconnect.
Check `continuousRunner` at `/health`. Keep the Harness service, SQLite data
directory and worktrees on persistent storage. Tasks requiring user approval
or a VS Code capability still require that input or device.

The single-host deployment is intended for a trusted team with shared project
visibility. Each session has a Git worktree on the server. Build and test
processes run with the service account's OS permissions. For untrusted projects
or private tenants, provision separate execution environments and enforce
project membership on every API and subscription.
