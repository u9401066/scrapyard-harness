// SPDX-License-Identifier: Apache-2.0
import type { ScrapyardRpcClient } from "@scrapyard/client";
import {
  type IdeLanguage,
  type IdeProfile,
  type IdeTool,
  ideLanguageForFile,
  ideLanguageSchema,
  ideProfileSchema,
  ideToolSchema,
} from "@scrapyard/protocol";
import * as vscode from "vscode";
import { allowedUri, verifyRoot } from "./node-capabilities.js";

// The extension list stays local. Installing a grammar alone does not show that
// a language server is running. Never activate providers during discovery.
const providers: Record<IdeLanguage, string[]> = {
  python: ["ms-python.vscode-pylance", "ms-pyright.pyright", "detachhead.basedpyright"],
  javascript: ["vscode.typescript-language-features"],
  typescript: ["vscode.typescript-language-features"],
  rust: ["rust-lang.rust-analyzer"],
  go: ["golang.go"],
  java: ["redhat.java"],
  c: ["ms-vscode.cpptools", "llvm-vs-code-extensions.vscode-clangd"],
  cpp: ["ms-vscode.cpptools", "llvm-vs-code-extensions.vscode-clangd"],
  csharp: ["ms-dotnettools.csharp"],
  ruby: ["Shopify.ruby-lsp"],
  php: ["vscode.php-language-features", "bmewburn.vscode-intelephense-client"],
  kotlin: ["fwcd.kotlin"],
  swift: ["swiftlang.swift-vscode"],
  vue: ["Vue.volar"],
  svelte: ["svelte.svelte-vscode"],
  html: ["vscode.html-language-features"],
  css: ["vscode.css-language-features"],
  json: ["vscode.json-language-features"],
  yaml: ["redhat.vscode-yaml"],
  shellscript: ["mads-hartmann.bash-ide-vscode"],
};

export function configuredTools(): IdeTool[] {
  const value = vscode.workspace
    .getConfiguration("scrapyard")
    .get<unknown>("nodeTools", ideToolSchema.options);
  const configured = ideToolSchema.array().safeParse(value);
  return configured.success
    ? ideToolSchema.options.filter((tool) => configured.data.includes(tool))
    : [];
}

export function trustedFolder() {
  const uri = vscode.workspace.workspaceFolders?.[0]?.uri;
  return vscode.workspace.isTrusted && uri?.scheme === "file" && !uri.authority
    ? uri.fsPath
    : undefined;
}

export async function nodeProfile(root: string, tools: IdeTool[]): Promise<IdeProfile> {
  await verifyRoot(root);
  const languages = new Set<IdeLanguage>();
  if (
    tools.some((tool) => tool === "diagnostics" || tool === "navigation" || tool === "refactor")
  ) {
    for (const document of vscode.workspace.textDocuments) {
      const language = ideLanguageForFile(document.uri.fsPath);
      if (!language || languages.has(language) || document.isClosed) continue;
      const mode = document.languageId.replace(/^(java|type)scriptreact$/, "$1script");
      if (mode !== language && !(mode === "jsonc" && language === "json")) continue;
      if (
        providers[language].some((id) => vscode.extensions.getExtension(id)?.isActive) &&
        (await allowedUri(root, document.uri))
      )
        languages.add(language);
    }
    for (const [uri, problems] of vscode.languages.getDiagnostics()) {
      const language = ideLanguageForFile(uri.fsPath);
      if (language && problems.length && !languages.has(language) && (await allowedUri(root, uri)))
        languages.add(language);
    }
  }
  return ideProfileSchema.parse({
    tools,
    languages: ideLanguageSchema.options.filter((item) => languages.has(item)),
  });
}

export function watchNodeProfile(
  client: ScrapyardRpcClient,
  sessionId: string,
  root: string,
  initial: IdeProfile,
  attached: () => boolean,
  reportFailure: () => void,
): vscode.Disposable {
  let disposed = false;
  let revision = 0;
  let published = initial.languages.join();
  let timer: NodeJS.Timeout | undefined;
  let pending = Promise.resolve();
  const current = () => !disposed && attached();
  async function update(request: number) {
    if (!current() || request !== revision) return;
    const profile = await nodeProfile(root, initial.tools);
    if (!current() || request !== revision || published === profile.languages.join()) return;
    await client.call("node.profile", { sessionId, profile });
    published = profile.languages.join();
  }
  function schedule() {
    if (!current()) return;
    const request = ++revision;
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending = pending
        .then(() => update(request))
        .catch(() => {
          if (current()) reportFailure();
        });
    }, 150);
  }
  async function saved(document: vscode.TextDocument) {
    if (!current() || !(await allowedUri(root, document.uri)) || !current()) return;
    // A save is useful for the activity timeline. Its path and content stay local.
    await client.call("node.activity", { sessionId, kind: "file_saved" });
  }
  const subscriptions = [
    vscode.window.onDidChangeActiveTextEditor(schedule),
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidCloseTextDocument(schedule),
    vscode.workspace.onDidChangeWorkspaceFolders(schedule),
    vscode.workspace.onDidSaveTextDocument((document) => {
      schedule();
      void saved(document).catch(() => {
        if (current()) reportFailure();
      });
    }),
    vscode.extensions.onDidChange(schedule),
    vscode.languages.onDidChangeDiagnostics(schedule),
  ];
  // Account for changes between registration and attach confirmation.
  schedule();
  return {
    dispose() {
      disposed = true;
      clearTimeout(timer);
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
}
