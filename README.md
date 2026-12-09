# scrapyard-harness

Local-first, event-sourced control plane for durable coding-agent sessions. This
foundation implements the Week 1 vertical slice entirely in **TypeScript**:

```text
PLAN → approval → shadow checkpoint → isolated patch → hooks/tests → resume/restore
```

The server, CLI, protocol, guards, and future VS Code Extension use one language
and one shared Zod contract package. There is no Python runtime, generated DTO
copy, or queue/database service to operate.

## Architecture

```text
packages/
├── protocol/                 # @scrapyard/protocol: shared Zod schemas + types
└── server/
    ├── http/                 # Fastify routes with Zod validation
    ├── store/                # node:sqlite WAL Event Store
    ├── backends/             # Git worktree + shadow checkpoint backend
    ├── workflow/             # Plan/Act kernel, resume, task orchestration
    └── model/                # OpenAI-compatible planning adapter
```

`node:sqlite` keeps deployment simple and avoids a native database dependency.
Every durable mutation appends an event with a per-session monotonic version.
Writes use `BEGIN IMMEDIATE`; restores append `CHECKPOINT_RESTORED` instead of
rewriting event history.

## Requirements

- Node.js 24 (or Node.js 22.13+)
- Git
- npm 11
- Docker only for the Compose/model deployment

## Local development

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

Register repositories below a directory owned by the server:

```sh
mkdir -p repos data
git clone https://github.com/example/project.git repos/project
SCRAPYARD_REPOSITORY_ROOT="$PWD/repos" \
SCRAPYARD_DATA_DIR="$PWD/data" \
npm run dev
```

`GET /v1/models` treats direct or nested Git repositories below the configured
root as remote workspaces. Repository IDs are path-safe; traversal and symlinks
outside that root are rejected.

## Minimal control flow

Create an isolated Plan session:

```sh
curl -sS -X POST http://127.0.0.1:8080/v1/sessions \
  -H 'content-type: application/json' \
  -d '{"repoId":"project"}'
```

Submit a manual `PlanSpec` from `@scrapyard/protocol` while bringing up the
inference service:

```json
{
  "plan": {
    "objective": "Add a deterministic greeting",
    "summary": "Change one tracked file and verify it.",
    "tasks": [
      {
        "id": "00000000-0000-4000-8000-000000000001",
        "title": "Update hello.txt",
        "verification": "hello.txt contains the expected greeting"
      }
    ]
  }
}
```

Then:

```text
POST /v1/sessions/:id/plan/manual
POST /v1/sessions/:id/approval                   {"approved":true}
POST /v1/sessions/:id/tools/apply_patch         {"patch":"..."}
GET  /v1/sessions/:id/checkpoints
POST /v1/sessions/:id/checkpoints/restore      {"checkpointSha":"..."}
POST /v1/sessions/:id/resume
```

`/v1/sessions/:id/plan` uses the configured OpenAI-compatible endpoint. The
system prefix, tool payload schema, temperature, and model ID stay at the stable
prefix boundary to improve KV-cache reuse.

The same operations are available from the workspace CLI:

```sh
npx scrapyard session-create project
npx scrapyard plan <session-id> --from-json plan.json
npx scrapyard approve <session-id>
npx scrapyard apply-patch <session-id> change.patch
npx scrapyard resume <session-id>
```

## Plan/Act and checkpoint guarantees

- `PLAN` cannot call mutating tools; this is enforced by the server, not by a
  prompt.
- `ACT` requires a recorded and approved `PlanSpec`.
- Patches reject `.env`, credential files, `.git`, SSH/AWS/GPG paths, traversal,
  and patches larger than 1 MiB.
- Each successful patch has a durable pre-tool and post-tool shadow commit.
  Shadow refs do not alter the source branch.
- A failed hook restores the pre-tool checkpoint before returning a failed tool
  result.
- A process restart can detect a `TOOL_PROPOSED` event without a matching
  `TOOL_RESULT`, restore its pre-tool state, and resume the operation.
- Restoring a checkpoint resets only the isolated session worktree and appends an
  immutable restoration event.

## Docker Compose

Copy `.env.example`, point `SCRAPYARD_MODEL_FILE` at a local GGUF file, and place
registered repositories under `./repos`:

```sh
cp .env.example .env
docker compose up --build
```

The stack starts `llama-server` with `--parallel 4` and the TypeScript
`scrapyard-server`. Open WebUI is intentionally deferred until the OpenAI
compatibility gateway is added in Week 2.

## Current scope and next boundary

Week 1 includes RemoteRepo sessions, Plan/Act, model planning, deterministic
hooks, worktree checkpoints, recovery, HTTP, CLI, Compose, and regression tests.
VS Code JSON-RPC, multi-agent Best-of-N, Open WebUI chat attachment, MCP Hub, and
Harness² replay remain explicit later boundaries. Their types will import
`@scrapyard/protocol` rather than introduce another generated contract system.
