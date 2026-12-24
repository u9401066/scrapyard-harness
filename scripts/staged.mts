// SPDX-License-Identifier: Apache-2.0

import { clientFlows } from "../apps/chat-ui/scripts/port-coverage.ts";
import { releaseDocs } from "./version.mts";

export function selectBiomeFiles(files: readonly string[]) {
  return files.filter(
    (path) => /\.(?:[mc]?[jt]s|json|md|css|ya?ml)$/.test(path) && path !== "package-lock.json",
  );
}

// These suites use disposable SQLite databases, Git worktrees and loopback
// sockets. No model endpoint, external service or production state is needed.
export const smokeTests = [
  "packages/kernel/tests/kernel.test.ts",
  "packages/plugins/tests/plugin-bus.test.ts",
  "packages/server/tests/policy.test.ts",
  "packages/server/tests/event-store.test.ts",
  "packages/server/tests/workflow.test.ts",
  "packages/server/tests/rpc.test.ts",
  "packages/vscode-client/tests/sidebar.test.ts",
  "packages/vscode-client/tests/local-bridge.test.ts",
];

const webRules: [RegExp, string][] = [
  [
    /ScrapyardThinking|ScrapyardWorkspace|ScrapyardContext|http\/web-access|model\/thinking/,
    "thinking.web context.planner",
  ],
  [
    /marked\.ts|workflowSpace|WorkflowPane|SidePaneHost|hfHubSearch|hubMention|vite\.config|ScrapyardContext\.svelte\.test/,
    "privacy.media",
  ],
  [
    /OrcaWorkbench|orcaWorkbench|orcaRenderer|WorkbenchLinks|WorktreeTerminal|src\/scrapyard\/routes\/orca|lib\/server\/orca|terminal\/inspect/,
    "orca.shell orca.navigation orca.fallback orca.console",
  ],
  [/ScrapyardOperations/, "board.retry goals.web"],
  [
    /server\/src\/(?:goals\/|http\/workspace\.ts|agents\/definitions\.ts)|protocol\/src\/(?:index|tools\/goals)\.ts/,
    "goals.web",
  ],
  [
    /ScrapyardWorkBoard|WorkEnvironment|WorkAgent|WorkGitHub|github-work|work-app|work-handoffs|work-environments|work-board|ScrapyardTaskCenter/,
    "desk.promote desk.nav work.ui work.order work.device work.agent hub.archived hub.web hub.group",
  ],
  [/ScrapyardVerification/, "desk.verify desk.phone"],
  [/WorkspaceCommands/, "desk.commands desk.jump desk.mobile desk.nav"],
  [
    /ScrapyardWorkflow|planned-guidance|src\/http\/workflow|(?:client|protocol)\/src\/workflow/,
    "desk.split desk.phone desk.verify desk.approval desk.mobile desk.commands desk.jump desk.reuse workflow.chart workflow.lock workflow.review workflow.checkpoint",
  ],
  [
    /ScrapyardRecipes|(?:protocol\/src|server\/src\/http)\/(?:recipes|integration-guard)/,
    "recipes.web recipes.stale recipes.conditions",
  ],
  [
    /ScrapyardAssembly|pluginKinds|assembly-fixture/,
    "recipes.web recipes.conditions assembly.graph assembly.history.web assembly.compare settings.plugins",
  ],
  [/ScrapyardLab|context-fixture/, "assembly.compare lab.compare"],
  [
    /WorkspaceAttachment|ChatAttachment|AttachmentsHost|\/attachments?(-images)?\.ts|chat-attachments/,
    "attachments.pick attachments.paste attachments.delivery",
  ],
  [/ScrapyardBranchTree/, "context.tree context.inherit branches.web branches.regenerate"],
  [
    /ScrapyardContext|protocol\/src\/context|usage-planner|output-budget|context\/report|http\/(workspace-updates|rpc)|client\/src\/output/,
    "lab.compare context.web context.planner output.web context.tree context.inherit board.retry mobile.shortcuts",
  ],
  [/SharedDraft|\/draft\.ts/, "drafts.web"],
  [/BranchConversation|ChatIme/, "branches.web branches.regenerate chat.ime"],
  [
    /ScrapyardSettings|IntegrationList|server\/src\/http\/integrations/,
    "desk.split desk.phone desk.catalog desk.verify desk.approval desk.mobile desk.commands desk.jump desk.reuse workflow.chart workflow.lock workflow.review workflow.checkpoint recipes.web recipes.stale assembly.graph assembly.compare lab.compare settings.plugins settings.integrations settings.roles settings.appearance side.composer side.empty",
  ],
  [
    /ScrapyardAppearance|AppearanceHost|switchTheme|messageSize|ChatMessage/,
    "settings.appearance chat.live chat.code branches.web branches.regenerate attachments.delivery",
  ],
  [/ScrapyardSideChat|server\/src\/http\/side-chat/, "side.web side.composer side.empty"],
  [
    /workspaces\/api\//,
    "sources.add sources.github desk.split desk.phone desk.catalog desk.verify desk.approval desk.mobile desk.commands desk.jump desk.reuse workflow.chart workflow.lock workflow.review workflow.checkpoint recipes.web recipes.stale context.web context.tree context.inherit settings.plugins settings.integrations side.web side.composer side.empty attachments.delivery drafts.web",
  ],
  [
    /ScrapyardLinks|routes\/workspaces\/pair|routes\/\+layout.server|lib\/server\/scrapyard/,
    "connect.web",
  ],
  [
    /ScrapyardTask(Center|Form)|Improvement(Progress|Topics)|improvement|task-center/,
    "hub.web hub.group environment.plan improvement.web improvement.timeline improvement.lanes improvement.quality improvement.topics glimmer.entry",
  ],
  [
    /ScrapyardWorkspace|WorkbenchLinks|workspace-updates|orca-(browser|usability)/,
    "glimmer.entry improvement.timeline improvement.topics",
  ],
  [
    /ProjectSources|github\/projects|ScrapyardProjects|server\/src\/environment|server\/src\/http\/projects|protocol\/src\/projects/,
    "sources.add sources.github projects.manage projects.setup projects.plan environment.save environment.plan environment.verify",
  ],
  [
    /PortFlows\.svelte\.test/,
    "attachments.delivery chat.drafts chat.delivery organize.web organize.mobile catalog.pending board.retry review.ranges review.batch review.limit",
  ],
  [/ScrapyardReview|server\/src\/http\/workspace\.ts/, "review.ranges review.batch review.limit"],
  [
    /ScrapyardWorkspace|ScrapyardPromote|ChatLayout/,
    "desk.promote desk.nav desk.split desk.phone desk.catalog desk.verify desk.approval desk.mobile desk.commands desk.jump desk.reuse workflow.chart workflow.lock workflow.review workflow.checkpoint recipes.web recipes.stale assembly.graph assembly.compare lab.compare context.web context.tree context.inherit attachments.delivery drafts.web branches.web branches.regenerate chat.ime settings.plugins settings.integrations settings.roles side.composer side.empty side.web chat.live chat.drafts chat.retry organize.web organize.mobile catalog.pending board.retry review.ranges review.batch mobile.shortcuts mobile.restore sources.add sources.github projects.manage projects.setup projects.plan hub.web hub.group environment.save environment.plan environment.verify",
  ],
  [
    /Nav(Menu|ConversationItem)|MobileNav|OrganizeConversation|ConvSidebar/,
    "desk.nav desk.catalog assembly.graph organize.web organize.mobile catalog.pending chat.drafts mobile.shortcuts hub.web connect.web settings.plugins settings.integrations",
  ],
  [
    /composerDrafts|ChatInput|ChatWindow|utils\/scroll\/(chatScroll\.svelte|geometry)\.ts/,
    "desk.split desk.phone desk.approval desk.jump desk.reuse attachments.delivery attachments.paste branches.web branches.regenerate chat.ime chat.drafts chat.delivery chat.retry chat.live side.composer side.empty side.web",
  ],
  [
    /NavMenu|NavConversationItem|ScrapyardWorkspace|work-board|workspace-updates|orca-projects|http\/web-access|workspaces\/api\//,
    "catalog.projects orca.navigation",
  ],
  [/workspace-updates/, "catalog.pending chat.drafts mobile.shortcuts board.retry hub.web"],
  [
    /Operations/,
    "context.web context.tree context.inherit board.retry chat.diagnostics mobile.shortcuts",
  ],
  [/Diagnostics/, "chat.diagnostics mobile.shortcuts"],
  [/orca-mobile\/.*(tree|search|FilesSheet)/, "mobile.files"],
  [/orca-mobile\/.*keyboard/, "mobile.keyboard"],
  [/orca-mobile\/.*(Drawer|drawer|motion)/, "mobile.drawer mobile.shortcuts"],
  [
    /orca-mobile\/mobile\.svelte\.test/,
    "desk.phone desk.mobile mobile.shortcuts mobile.restore mobile.files mobile.keyboard mobile.drawer",
  ],
  [/orca-mobile\//, "desk.phone mobile.shortcuts"],
  [
    /client\/src\/presentation\.ts/,
    "desk.split desk.phone desk.catalog desk.verify desk.approval desk.mobile desk.commands desk.jump desk.reuse workflow.chart workflow.lock workflow.review workflow.checkpoint recipes.web recipes.stale chat.code chat.live",
  ],
  [
    /presentation\.|CodeBlock|Markdown|code-fences|fence-fixture|parseBlocks|CopyToClipBoardBtn|marked\.ts|ScrapyardWorkspace/,
    "chat.code chat.live chat.fences",
  ],
];

const serverRules: [RegExp, string][] = [
  [
    /local-network|inference-catalog|gateway-health|model\/(router|openai-agent|tool-markup|capacity)|\/src\/(server|config)\.ts|\/tests\/arena\//,
    "inference-route",
  ],
  [/\/tests\/arena(?:\/|\.test\.)/, "arena"],
  [/environment\.ts|exercise-(set|score|replay)|live-exercises/, "environment"],
  [/(http|store)\/projects|repository-registry/, "projects"],
  [/mcp\/|mcp-server/, "mcp-hub"],
  [/\/lsp[-/]/, "lsp-provider"],
  [/meta-harness/, "meta-harness"],
  [/\/hooks\.ts|manifest-runtime|scrapyard\.manifest\.yaml|guard-sensitive-files/, "workflow"],
  [/http\/workspace|web-access|ui-projection/, "workspace-review"],
  [/http\/rpc/, "rpc"],
  [/\/persistence\/continuous-runner/, "continuous-runner"],
  [/store\/|persistence\//, "event-store"],
  [/control\/|\/approvals\//, "v09-user-controls"],
  [/\/goals\//, "v07-living-goals-and-acp"],
  [/\/terminal\//, "smart-terminal"],
  [/\/policy/, "policy"],
  [/\/instructions/, "instructions"],
  [/\/agents\/definitions/, "agent-definitions"],
  [/\/agents\//, "multi-agent"],
  [/\/context\//, "llama-context"],
  [/\/plugins\/|\/skills\//, "dsh-tools"],
  [/\/model\/|\/reasoning\//, "v08-streaming-reasoning-mcp"],
  [/\/code-(mutate|hygiene|search)\//, ""],
  [/\/code-review\/entity-merge/, "entity-merge"],
  [/\/code-review\//, "structural-diff"],
  [/\/http\//, "http"],
];

export const ideBrowserTest = "packages/vscode-client/tests/side-webview.test.ts";
const sideChatTest = "packages/server/tests/side-chat.test.ts";
const conversationTest = "packages/vscode-client/tests/conversation.test.ts";

export function selectChecks(paths: string[], smokeOnly = false) {
  const tests = new Set<string>(),
    flows = new Set<string>(),
    plugins = new Set<string>();
  let tooling = false,
    device = false,
    version = false;
  const milestone = paths.some((path) => /^releases\/v\d+\.\d+\.\d+\.md$/.test(path));
  if (
    milestone ||
    paths.some((path) =>
      /^packages\/server\/(?:src\/(?:persistence\/|server\.ts|cli\.ts|agents\/multi-agent|backends\/git-worktree|store\/event-store|code-search\/read-symbol|http\/app)|tests\/gateway)/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/gateway.test.ts");
  }
  if (
    paths.some((path) =>
      /packages\/server\/src\/(?:store\/|goals\/|persistence\/|agents\/definitions|http\/(?:workspace|app)|plugins\/goal-mode)|plugins\/scrapyard-goal-mode|packages\/protocol\/src\/(?:index|tools\/goals)/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/goal-continuity.test.ts");
    tests.add("packages/server/tests/goal-dependencies.test.ts");
    tests.add("packages/server/tests/goal-verifier-continuity.test.ts");
  }
  if (
    milestone ||
    paths.some((p) =>
      /^packages\/server\/(?:src\/(?:agents\/(?:multi-agent|candidate-review)|model\/openai-agent|context\/run-context)|tests\/candidate-review\.test)\.ts$/.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/candidate-review.test.ts");
  if (
    milestone ||
    paths.some((path) =>
      /(?:observer|web-access|task-center|http\/(?:app|rpc)|vscode-client\/src\/extension)\.ts$/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/observer.test.ts");
  }
  if (
    milestone ||
    paths.some((path) =>
      /^packages\/(?:server\/src\/(?:acp\/|cli\.ts|http\/(?:app|openai-gateway)\.ts|store\/schema\.ts)|(?:client|protocol)\/src\/acp\.ts)/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/acp.test.ts");
  }
  if (
    milestone ||
    paths.some((path) => /server\/src\/(?:acp\/internal|model\/openai-agent)\.ts$/.test(path))
  ) {
    tests.add("packages/server/tests/v07-living-goals-and-acp.test.ts");
    tests.add("packages/server/tests/v08-streaming-reasoning-mcp.test.ts");
  }
  const allPorts =
    milestone ||
    paths.some((path) =>
      /^(?:references\/upstreams\.yaml|scripts\/(?:ports(?:\.test)?|smoke-coverage)\.mts|apps\/chat-ui\/scripts\/port-coverage\.ts)$/.test(
        path,
      ),
    );
  const smoke =
    smokeOnly ||
    milestone ||
    paths.some((path) => !/\.(?:md|txt|png|jpg|svg)$/i.test(path) || path.startsWith("plugins/"));
  if (
    milestone ||
    paths.some((p) => /model\/(retry-after|openai|openai-agent)\.ts$|http\/app\.ts$/.test(p))
  )
    tests.add("packages/server/tests/retry-after.test.ts");
  if (
    milestone ||
    paths.some((p) =>
      /^packages\/server\/src\/(?:model\/(?:usage|openai|openai-agent|output-budget|router|types|thinking|capacity|inference-catalog)|context\/(?:report|usage-planner)|persistence\/gateway-cli|config|services|agents\/multi-agent|http\/(?:app|openai-gateway)|goals\/service|store\/event-store|workflow\/engine)\.ts$/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/output-budget.test.ts");
    tests.add("packages/server/tests/output-recovery.test.ts");
    tests.add("packages/server/tests/v04-plugins-and-loop.test.ts");
    tests.add("packages/server/tests/http.test.ts");
    tests.add("packages/server/tests/chat-memory.test.ts");
  }
  if (smoke) {
    for (const test of smokeTests) tests.add(test);
    device = true;
  }
  if (
    milestone ||
    paths.some((path) =>
      /^packages\/server\/src\/(?:local-network|terminal\/|lsp\/|mcp\/|model\/|reasoning\/|backends\/|services|config|context\/(?:llama|tokenizer|summary-worker))/.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/local-boundary.test.ts");
  if (
    paths.some((path) =>
      /^packages\/server\/src\/(?:model\/(?:thinking|openai-agent)|control\/service)\.ts$/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/v09-user-controls.test.ts");
    tests.add("packages/server/tests/output-budget.test.ts");
    tests.add("packages/server/tests/output-recovery.test.ts");
  }
  if (
    milestone ||
    paths.some((path) =>
      /^(?:packages\/kernel\/src\/|packages\/server\/(?:src\/(?:agents\/(?:multi-agent|activation|tool-router)|goals\/service|plugins\/lsp-verify|model\/(?:openai-agent|router|types))|tests\/live-rename)\.ts$|docs\/evidence\/.*\.jsonl$|scripts\/(?:evidence\.test|failure-evidence|rename-score)\.mts$)/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/failure-evidence.test.ts");
    tests.add("packages/server/tests/rename-routing.test.ts");
    tooling = true;
  }
  if (
    paths.some((path) =>
      /^(?:packages\/server\/(?:src\/(?:agents\/(?:harness2|multi-agent)|workflow\/engine|manifest-runtime|http\/(?:app|rpc|openai-gateway|monitor)|store\/event-store|services|config|policy|hooks)|tests\/live-harness2)\.ts|packages\/(?:protocol|client)\/src\/index\.ts|(?:manifests\/)?scrapyard\.manifest\.yaml)$/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/harness2.test.ts");
  }
  if (
    paths.some((p) =>
      /^(?:\.scrapyard\/agents\/verifier\.md|packages\/server\/src\/agents\/(?:candidate-review|multi-agent)\.ts)$/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/harness2.test.ts");
    tests.add("packages/server/tests/candidate-review.test.ts");
  }
  if (
    paths.some((p) =>
      /^packages\/server\/src\/(?:code-(?:mutate|search)\/|plugins\/code-mutate\.ts)/.test(p),
    )
  ) {
    tests.add("packages/server/tests/code-mutate.test.ts");
    tests.add("packages/server/tests/code-search.test.ts");
    tests.add("packages/server/tests/tool-fidelity.test.ts");
    tests.add("packages/server/tests/script-modules.test.ts");
  }
  if (
    paths.some((path) => /^packages\/server\/src\/http\/(?:openai-gateway|monitor)\.ts$/.test(path))
  )
    tests.add("packages/server/tests/v09-user-controls.test.ts");
  if (paths.some((path) => /^packages\/server\/src\/model\/openai(?:-agent)?\.ts$/.test(path))) {
    tests.add("packages/server/tests/hardening-regressions.test.ts");
  }
  if (
    paths.some((p) =>
      /\/(?:agents\/multi-agent|lsp-verify\/delivery|code-search\/typescript-language-service|tests\/delivery-repair\.test)\.ts$/.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/delivery-repair.test.ts");
  if (paths.some((path) => /\/agents\/tool-router\.ts$|\/plugins\/lsp-verify\.ts$/.test(path))) {
    tests.add("packages/server/tests/v05-adaptive-harness.test.ts");
    tests.add("packages/server/tests/code-mutate.test.ts");
  }
  if (
    paths.some((path) =>
      /github\/projects|web-access|workspace[s]?\/api\/|protocol\/src\/projects|store\/schema|workflow\/engine/.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/projects.test.ts");
  if (
    allPorts ||
    paths.some((path) =>
      /improvement|WorkAgent|WorkGitHub|github-work|work-app|work-handoffs|work-environments|work-board|task-center|model\/openai\.ts|http\/(rpc|projects|workspace-updates|web-access)|store\/(schema|event-store)|workflow\/engine|control\/service|workspace[s]?\/api\/|packages\/(protocol|client)\/src\/index/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/task-center.test.ts");
    tests.add("packages/server/tests/improvement-feed.test.ts");
    tests.add("packages/server/tests/work-board.test.ts");
    if (paths.some((p) => /agents\/multi-agent|recipes\.ts|WorkAgent/.test(p)))
      tests.add("packages/server/tests/multi-agent.test.ts");
  }
  if (
    allPorts ||
    paths.some((path) =>
      /^(?:plugins\/|packages\/plugins\/src\/|packages\/server\/src\/(?:plugins\/|agents\/(?:definitions|tool-router)|goals\/service|mcp\/hub|services|http\/(?:app|rpc))|packages\/protocol\/src\/index)/.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/plugin-capabilities.test.ts");
  if (
    paths.some((path) =>
      /^(?:plugins\/scrapyard-goal-mode\/|packages\/server\/src\/goals\/service\.ts)/.test(path),
    )
  )
    tests.add("packages/server/tests/v07-living-goals-and-acp.test.ts");
  if (
    paths.some((path) =>
      /^(?:plugins\/scrapyard-core\/|packages\/server\/src\/(?:mcp\/hub|plugins\/core-plugins)\.ts)/.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/mcp-hub.test.ts");
  if (
    allPorts ||
    paths.some((path) =>
      /docs\/evidence\/exercises-|projects\.ts|web-access|store\/schema|workspace[s]?\/api\//.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/environment.test.ts");
  if (
    allPorts ||
    paths.some((path) =>
      /packages\/(server\/src\/(http\/(integrations|web-access|app|openai-gateway)|services|plugins\/(integration-access|capabilities|assembly)|agents\/(multi-agent|activation|tool-router)|goals\/service|mcp\/hub|skills\/runtime|hooks|store\/event-store|workflow\/engine)|protocol\/src\/index)\.ts$|workspaces\/api\//.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/integrations.test.ts");
  if (
    paths.some((p) =>
      /assembly-(?:probe|fixture)|ScrapyardAssembly|scrapyard-code-search\/|server\/src\/code-search\//.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/integrations.test.ts");
  if (
    allPorts ||
    paths.some((path) =>
      /packages\/(server\/src\/(http\/(app|rpc|workspace-updates|web-access)|store\/event-store)|protocol\/src\/index)\.ts$|workspaces\/api\//.test(
        path,
      ),
    )
  )
    tests.add("packages/server/tests/session-organization.test.ts");
  if (
    allPorts ||
    paths.some((p) =>
      /packages\/(server\/src\/(http\/(app|workspace|web-access|openai-gateway)|store\/(event-store|session-branch))|protocol\/src\/index)\.ts$|workspaces\/api\//.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/session-branch.test.ts");
  if (
    allPorts ||
    paths.some((p) =>
      /packages\/(server\/src\/(http\/(app|web-access|draft)|store\/(schema|event-store))|protocol\/src\/(index|draft))\.ts$|workspaces\/api\//.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/draft.test.ts");
  if (
    allPorts ||
    paths.some((p) =>
      /packages\/(server\/src\/(config|http\/(app|rpc|workspace|web-access|openai-gateway|attachments|attachment-images)|store\/(event-store|session-branch)|workflow\/engine)|protocol\/src\/(index|attachments))\.ts$|workspaces\/api\//.test(
        p,
      ),
    )
  )
    tests.add("packages/server/tests/chat-attachments.test.ts");
  if (
    allPorts ||
    paths.some((p) =>
      /^(?:apps\/chat-ui\/src\/lib\/components\/context-fixture|packages\/server\/tests\/live-context|plugins\/scrapyard-(?:toon|context)\/|packages\/(?:server\/src\/(?:context\/|skills\/|workflow\/engine|model\/|agents\/multi-agent|store\/|http\/(?:web-access|app|openai-gateway)|plugins\/(?:agent-messages|integration-access|core-plugins)|manifest-runtime|config|services|errors)|plugins\/src\/agent-plugin|protocol\/src\/(?:index|context|tools\/git-workflow)))/.test(
        p,
      ),
    )
  ) {
    for (const suite of [
      "context-compaction",
      "output-budget",
      "output-recovery",
      "live-context",
      "tokenizer",
      "context-policy",
      "summary-worker",
      "context-evidence",
      "chat-memory",
      "v06-autonomous-24x7",
      "v09-user-controls",
      "llama-context",
      "meta-harness",
      "agent-messages",
      "skill-context",
      "input-refinement",
    ])
      tests.add(`packages/server/tests/${suite}.test.ts`);
  }
  if (
    paths.some((path) =>
      /ScrapyardRecipes|packages\/(?:server\/src\/http\/(?:integration-guard|recipes|integrations|rpc)|client\/src\/(?:presentation|index)|protocol\/src\/recipes|vscode-client\/src\/extension)\.ts/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/integrations.test.ts");
    tests.add(conversationTest);
  }
  if (
    paths.some((p) =>
      /WorkspaceCommands|planned-workflow|planned-guidance|backends\/git-worktree|continuous-runner|workflow\/|src\/model\/openai(?:-agent)?\.ts|protocol\/src\/(index|workflow)|event-store|multi-agent|ScrapyardWorkflow|src\/http\/(workflow|rpc|web-access)/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/planned-workflow.test.ts");
    tests.add("packages/server/tests/continuous-runner.test.ts");
    tests.add("packages/server/tests/milestones.test.ts");
    tests.add(conversationTest);
  }
  if (allPorts) {
    tests.add(ideBrowserTest);
    tests.add(sideChatTest);
    tests.add(conversationTest);
    tests.add("packages/server/tests/workspace-review.test.ts");
    tests.add("packages/plugins/tests/agent-plugin.test.ts");
    tests.add("packages/server/tests/agent-messages.test.ts");
    tooling = true;
  }
  const allFlows =
    allPorts ||
    paths.some((path) =>
      /^apps\/chat-ui\/(?:scripts\/port-coverage\.ts|package\.json|vitest\.config\.ts|vite\.config\.ts)$/.test(
        path,
      ),
    );
  if (
    allPorts ||
    paths.some((p) =>
      /packages\/server\/(?:src\/(?:agents\/(?:focused-edit|multi-agent|tool-router)|store\/task-environment|environment|plugins\/integration-access)|tests\/focused-edit)/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/focused-edit.test.ts");
  }
  if (allFlows) for (const id of clientFlows) flows.add(id);
  if (
    allPorts ||
    paths.some((path) =>
      /Scrapyard(?:Links|Ide|Node|Workspace|Operations)|workspaces\/api\/|packages\/(?:vscode-client\/(?:src|tests)\/(?:node-|connection|extension|conversation)|protocol\/src\/(?:index|ide)|server\/(?:src\/http\/(?:rpc|ide-pool|app|web-access|workspace|monitor)|src\/lsp\/|tests\/ide-))/.test(
        path,
      ),
    )
  ) {
    tests.add("packages/server/tests/ide-presence.test.ts");
    tests.add("packages/server/tests/ide-pool.test.ts");
    tests.add("packages/server/tests/ide-web.test.ts");
    tests.add("packages/server/tests/ide-fleet.test.ts");
    tests.add("packages/server/tests/lsp-provider.test.ts");
    tests.add("packages/vscode-client/tests/node-capabilities.test.ts");
    tests.add("packages/vscode-client/tests/connection.test.ts");
    tests.add(conversationTest);
    flows.add("handoff.web");
    flows.add("handoff.presence");
    flows.add("nodes.web");
    flows.add("nodes.sync");
    flows.add("fleet.web");
  }
  if (
    allPorts ||
    paths.some((p) =>
      /ProjectEditor|ProjectSources|Scrapyard(Projects|Promote|Workspace|TaskCenter|WorkBoard)|github\/(projects|gitlab)|gitlab-projects|work-board|(?:http|protocol\/src)\/projects|http\/rpc|workflow\/engine|store\/event-store|vscode-client\/src\/extension|client\/src\/presentation|orca-projects/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/gitlab-projects.test.ts");
    tests.add("packages/server/tests/projects.test.ts");
    tests.add("packages/server/tests/work-board.test.ts");
    tests.add(conversationTest);
    for (const id of [
      "projects.hub",
      "desk.promote.multi",
      "sources.gitlab",
      "projects.providers",
      "sources.boundary",
      "desk.promote",
      "desk.nav",
      "projects.manage",
      "sources.github",
      "sources.add",
      "work.ui",
    ])
      flows.add(id);
  }
  if (
    allPorts ||
    paths.some((p) =>
      /improvement-(?:lanes|feed|quality|threads)|model\/(?:discovery|draft-tools)|(?:client|protocol)\/src\/improvement\.ts/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/improvement-lanes.test.ts");
    tests.add("packages/server/tests/improvement-feed.test.ts");
    tests.add("packages/server/tests/improvement-quality.test.ts");
    flows.add("improvement.lanes");
    flows.add("improvement.quality");
  }
  if (
    allPorts ||
    paths.some((p) =>
      /agent-activity|AgentActivity|agents\/multi-agent|workflow\/engine|store\/event-store|client\/src\/presentation|protocol\/src\/index|http\/(rpc|workspace-updates)|chat-agents|ScrapyardWorkspace|ChatWindow/.test(
        p,
      ),
    )
  ) {
    tests.add("packages/server/tests/agent-activity.test.ts");
    tests.add("packages/server/tests/multi-agent.test.ts");
    tests.add(conversationTest);
    tests.add(ideBrowserTest);
    flows.add("chat.agent.activity");
  }
  for (const path of paths) {
    if (
      path.includes("arena-rescue-") ||
      path.endsWith("/arena/rescue.ts") ||
      path.endsWith("/arena/bridge.ts")
    )
      tests.add("packages/server/tests/rescue.test.ts");
    if (path.includes("arena-calibration-") || path.endsWith("/arena/calibration.ts"))
      tests.add("packages/server/tests/calibration.test.ts");
    if (path.endsWith("/persistence/improvement-lanes.ts"))
      tests.add("packages/server/tests/improvement-lanes.test.ts");
    if (/draft-review|evidence\/drafts-/.test(path))
      tests.add("packages/server/tests/draft-review.test.ts");
    if (/code-fences|fence-fixture|evidence\/fences-/.test(path)) {
      tests.add(ideBrowserTest);
      flows.add("chat.fences");
    }
    if (/tool-matrix|live-rename/.test(path))
      tests.add("packages/server/tests/tool-matrix.test.ts");
    if (/assembly|integration-access/.test(path))
      tests.add("packages/server/tests/integrations.test.ts");
    if (/gateway-(?:soak|pulse)|gateway-cli/.test(path))
      tests.add("packages/server/tests/gateway-pulse.test.ts");
    if (/^packages\/server\/src\/(?:persistence\/gateway-(?:preflight|cli)|config)\.ts$/.test(path))
      tests.add("packages/server/tests/gateway-preflight.test.ts");
    if (
      /local-network|inference-catalog|native-transport|retry-after|synthetic-directory/.test(path)
    )
      tests.add("packages/server/tests/native-transport.test.ts");
    if (path.startsWith("docs/evidence/arena-")) tests.add("packages/server/tests/arena.test.ts");
    if (
      /^(scripts\/(.*\.mts|tsconfig\.json)|\.githooks\/|\.github\/workflows\/|package\.json$)/.test(
        path,
      )
    )
      tooling = true;
    if (
      releaseDocs.includes(path) ||
      /package(-lock)?\.json$|scrapyard\.manifest\.yaml|^releases\/|^scripts\/version|^packages\/protocol\/src\/index\.ts/.test(
        path,
      )
    )
      version = true;
    if (/^plugins\/[^/]+\//.test(path)) plugins.add(path.split("/").slice(0, 2).join("/"));
    if (
      /^plugins\/scrapyard-toon\/|^packages\/server\/src\/(?:plugins\/agent-messages|model\/(?:openai-agent|router)|agents\/multi-agent|services)\.ts$/.test(
        path,
      )
    ) {
      tests.add("packages/server/tests/agent-messages.test.ts");
      tests.add("packages/server/tests/v05-adaptive-harness.test.ts");
      tests.add("packages/server/tests/v06-autonomous-24x7.test.ts");
    }
    if (!/\.(?:[mc]?[jt]s|svelte|css|html|ya?ml|json)$/.test(path)) continue;
    if (/^packages\/[^/]+\/tests\/.*\.test\.ts$/.test(path)) {
      tests.add(path);
      continue;
    }
    const devicePath = /^apps\/chat-ui\/(tests\/|src\/(scrapyard|lib\/server)\/)/.test(path);
    if (devicePath) device = true;
    if (
      /agents\/(?:activation|tool-router)|plugins\/integration-access|client\/src\/presentation|ScrapyardSettings|http\/integrations/.test(
        path,
      )
    ) {
      flows.add("recipes.conditions");
      flows.add("assembly.graph");
    }
    if (
      /ScrapyardWorkspace|ChatLayout|NavMenu|workspaces\/api|client\/src\/presentation|src\/tools\/terminal|src\/http\/web-access/.test(
        path,
      )
    )
      for (const id of ["orca.shell", "orca.navigation", "orca.fallback", "orca.console"])
        flows.add(id);
    if (
      /ScrapyardOperations|refinement|agents\/harness2|git-workflow\/service|http\/workspace\.ts|packages\/client\/src\/presentation\.ts/.test(
        path,
      )
    )
      flows.add("harness2.web");
    if (/packages\/server\/src\/(?:git-workflow\/service|backends\/git-worktree)\.ts/.test(path)) {
      tests.add("packages/server/tests/git-workflow-review.test.ts");
      tests.add("packages/server/tests/v04-plugins-and-loop.test.ts");
    }
    if (/protocol\/src\/refinement\.ts/.test(path))
      tests.add("packages/server/tests/harness2.test.ts");
    const web = webRules.find(([pattern]) => pattern.test(path));
    if (web) for (const id of web[1].split(" ")) flows.add(id);
    else if (path.startsWith("apps/chat-ui/src/") && !devicePath) flows.add("chat.live");
    if (path === "packages/client/src/presentation.ts")
      tests.add("packages/server/tests/task-center.test.ts");
    if (path.includes("ScrapyardWorkspace.svelte.test")) {
      for (const id of ["chat.code", "chat.diagnostics"]) flows.add(id);
    }
    if (
      /^packages\/vscode-client\/(src\/(chat-|side-chat|session-list|extension)|package\.json)|^packages\/client\/presentation\/|^apps\/chat-ui\/scripts\/port-coverage/.test(
        path,
      )
    ) {
      tests.add(ideBrowserTest);
      tests.add(conversationTest);
    }
    if (
      /^packages\/(server\/src\/(http\/(side-chat|rpc|openai-gateway|workspace|web-access)|store\/(schema|event-store))|protocol\/src\/index)/.test(
        path,
      )
    )
      tests.add(sideChatTest);
    if (/^packages\/kernel\//.test(path)) tests.add("packages/kernel/tests/kernel.test.ts");
    if (/^packages\/plugins\/|^plugins\//.test(path))
      tests.add("packages/plugins/tests/agent-plugin.test.ts");
    if (/^packages\/(client|vscode-client)\//.test(path))
      tests.add(
        "packages/vscode-client/tests/" +
          (/session-list|presentation/.test(path) ? "sidebar" : "conversation") +
          ".test.ts",
      );
    if (/^packages\/server\/|scrapyard\.manifest\.yaml|guard-sensitive-files/.test(path)) {
      const suite = serverRules.find(([pattern]) => pattern.test(path))?.[1] ?? "workflow";
      tests.add("packages/server/tests/" + (suite || path.split("/")[3]) + ".test.ts");
    }
    if (path.startsWith("packages/protocol/src/")) tests.add("packages/server/tests/http.test.ts");
  }
  for (const id of flows)
    if (!clientFlows.includes(id)) throw new Error("Unknown client flow " + id);
  return {
    tests: [...tests],
    flows: [...flows],
    plugins: [...plugins],
    tooling,
    device,
    version,
    smoke,
    allFlows,
    allPorts,
  };
}
