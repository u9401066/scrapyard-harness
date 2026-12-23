import { promises as fs } from "node:fs";
import path from "node:path";
import type { SymbolNavInput } from "@scrapyard/protocol";
import * as ts from "typescript";
import { createUnifiedPatch } from "../code-mutate/unified-diff.js";
import { isScriptFile } from "./script-files.js";
import { relativePath, resolveWorkspacePath, trackedSourceFiles } from "./workspace.js";

export type SymbolNavResult = {
  action: SymbolNavInput["action"];
  results:
    | { definitions: SymbolLocation[] }
    | { references: SymbolLocation[] }
    | { hover: string | null }
    | { diagnostics: DiagnosticResult[] };
};

export type SymbolLocation = {
  file: string;
  line: number;
  character: number;
  kind: string;
  name: string;
};

export type DiagnosticResult = {
  file: string;
  line: number;
  character: number;
  message: string;
  category: "error" | "warning" | "suggestion" | "message";
  code: number;
};

export type RefactorResult = {
  title: string;
  patch: string;
  files: string[];
  changes: number;
};

type LanguageServiceState = {
  service: ts.LanguageService;
  files: Map<string, string>;
  versions: Map<string, string>;
};

export class TypeScriptLanguageService {
  private readonly states = new Map<string, LanguageServiceState>();

  async query(worktreePath: string, input: SymbolNavInput): Promise<SymbolNavResult> {
    if (!input.filePath) {
      throw new Error(`${input.action} requires filePath`);
    }
    const filePath = await resolveWorkspacePath(worktreePath, input.filePath);
    if (!isScriptFile(filePath)) {
      throw new Error("TypeScript LanguageService supports TS/JS files only");
    }
    const state = await this.state(worktreePath);
    await this.refresh(state, filePath);
    if (input.action === "diagnostics") {
      return {
        action: input.action,
        results: {
          diagnostics: [
            ...state.service.getSyntacticDiagnostics(filePath),
            ...state.service.getSemanticDiagnostics(filePath),
          ].map((diagnostic) => formatDiagnostic(worktreePath, diagnostic)),
        },
      };
    }
    if (input.line === undefined || input.character === undefined) {
      throw new Error(`${input.action} requires line and character`);
    }
    const source = state.service.getProgram()?.getSourceFile(filePath);
    if (!source) {
      throw new Error(`TypeScript could not load ${input.filePath}`);
    }
    const position = ts.getPositionOfLineAndCharacter(source, input.line, input.character);
    if (input.action === "definition") {
      return {
        action: input.action,
        results: {
          definitions: (state.service.getDefinitionAtPosition(filePath, position) ?? []).map(
            (definition) => formatLocation(worktreePath, definition),
          ),
        },
      };
    }
    if (input.action === "references") {
      return {
        action: input.action,
        results: {
          references: (state.service.findReferences(filePath, position) ?? [])
            .flatMap((reference) => reference.references)
            .map((reference) =>
              formatLocation(worktreePath, {
                fileName: reference.fileName,
                textSpan: reference.textSpan,
                kind: reference.isWriteAccess ? "write" : "reference",
                name: path.basename(reference.fileName),
              }),
            ),
        },
      };
    }
    if (input.action === "hover") {
      const info = state.service.getQuickInfoAtPosition(filePath, position);
      return {
        action: input.action,
        results: {
          hover: info
            ? ts.displayPartsToString(info.displayParts) +
              (info.documentation?.length ? `\n${ts.displayPartsToString(info.documentation)}` : "")
            : null,
        },
      };
    }
    throw new Error(`${input.action} is not handled by TypeScript LanguageService`);
  }

  clear(worktreePath?: string): void {
    if (worktreePath) {
      this.states.delete(path.resolve(worktreePath));
      return;
    }
    this.states.clear();
  }

  async diagnostics(
    worktreePath: string,
    filePaths: readonly string[],
  ): Promise<DiagnosticResult[]> {
    const state = await this.state(worktreePath);
    const diagnostics: DiagnosticResult[] = [];
    for (const relative of filePaths) {
      const filePath = await resolveWorkspacePath(worktreePath, relative);
      await this.refresh(state, filePath);
      diagnostics.push(
        ...[
          ...state.service.getSyntacticDiagnostics(filePath),
          ...state.service.getSemanticDiagnostics(filePath),
        ].map((diagnostic) => formatDiagnostic(worktreePath, diagnostic)),
      );
    }
    return diagnostics;
  }

  async externalReferences(worktreePath: string, filePathInput: string): Promise<SymbolLocation[]> {
    const filePath = await resolveWorkspacePath(worktreePath, filePathInput);
    const state = await this.state(worktreePath);
    await this.refresh(state, filePath);
    const source = state.service.getProgram()?.getSourceFile(filePath);
    if (!source) {
      throw new Error(`TypeScript could not load ${filePathInput}`);
    }
    const results = new Map<string, SymbolLocation>();
    const visit = (node: ts.Node): void => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node)) &&
        node.name &&
        ts.canHaveModifiers(node) &&
        ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        const position = node.name.getStart(source);
        for (const reference of state.service.findReferences(filePath, position) ?? []) {
          for (const entry of reference.references) {
            if (path.resolve(entry.fileName) === path.resolve(filePath)) {
              continue;
            }
            const location = formatLocation(worktreePath, {
              fileName: entry.fileName,
              textSpan: entry.textSpan,
              kind: "reference",
              name: node.name.getText(source),
            });
            results.set(
              `${location.file}:${location.line}:${location.character}:${location.name}`,
              location,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
    return [...results.values()];
  }

  async rename(
    worktreePath: string,
    input: {
      filePath: string;
      line: number;
      character: number;
      newName: string;
    },
  ): Promise<RefactorResult> {
    const filePath = await resolveWorkspacePath(worktreePath, input.filePath);
    const state = await this.state(worktreePath);
    await this.refresh(state, filePath);
    const source = state.service.getProgram()?.getSourceFile(filePath);
    if (!source) {
      throw new Error(`TypeScript could not load ${input.filePath}`);
    }
    const position = ts.getPositionOfLineAndCharacter(source, input.line, input.character);
    const locations =
      state.service.findRenameLocations(filePath, position, false, false, {
        providePrefixAndSuffixTextForRename: true,
      }) ?? [];
    if (locations.length === 0) {
      throw new Error("no rename locations were found");
    }
    const changes = locations.map((location) => ({
      fileName: location.fileName,
      textChanges: [
        {
          span: location.textSpan,
          newText: `${location.prefixText ?? ""}${input.newName}${location.suffixText ?? ""}`,
        },
      ],
    }));
    return this.buildRefactorPatch(worktreePath, state, `rename to ${input.newName}`, changes);
  }

  async organizeImports(worktreePath: string, filePathInput: string): Promise<RefactorResult> {
    const filePath = await resolveWorkspacePath(worktreePath, filePathInput);
    const state = await this.state(worktreePath);
    await this.refresh(state, filePath);
    const changes = state.service.organizeImports(
      { type: "file", fileName: filePath },
      {},
      {
        importModuleSpecifierPreference: "relative",
        quotePreference: "double",
      },
    );
    return this.buildRefactorPatch(worktreePath, state, "organize imports", changes);
  }

  // Use a private compiler view. Never let a speculative snapshot affect
  // symbol navigation, another agent or the live worktree.
  async deliveryImport(root: string, file: string, before: string, current: string) {
    if (!isScriptFile(file) || before === current) return;
    const absolute = await resolveWorkspacePath(root, file);
    const tracked = await trackedSourceFiles(root);
    if (tracked.length > 256 || !tracked.includes(file)) return;
    const compiler = new TypeScriptLanguageService();
    const state = await compiler.state(root, tracked);
    try {
      if (state.files.get(absolute) !== current) return;
      const inspect = (text: string) => {
        state.files.set(absolute, text);
        state.versions.set(absolute, String(Number(state.versions.get(absolute) ?? 0) + 1));
        return [
          ...state.service.getSyntacticDiagnostics(absolute),
          ...state.service.getSemanticDiagnostics(absolute),
        ].filter((d) => d.category === ts.DiagnosticCategory.Error);
      };
      // Limit the automatic pass to one new, specific unresolved name.
      if (inspect(before).length) return;
      const errors = inspect(current);
      const d = errors[0];
      if (errors.length !== 1 || d?.code !== 2304 || d.start === undefined || !d.length) return;
      const name = current.slice(d.start, d.start + d.length);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
      const source = state.service.getProgram()?.getSourceFile(absolute);
      if (!source) return;
      const actions = state.service
        .getCodeFixesAtPosition(
          absolute,
          d.start,
          d.start + d.length,
          [2304],
          {},
          {
            quotePreference: "double",
            importModuleSpecifierPreference: "relative",
          },
        )
        .filter((f) => f.fixName === "import");
      const fix = actions[0],
        change = fix?.changes[0],
        edit = change?.textChanges[0];
      if (
        actions.length !== 1 ||
        !fix ||
        fix.commands?.length ||
        fix.changes.length !== 1 ||
        !change ||
        change.isNewFile ||
        change.fileName !== absolute ||
        change.textChanges.length !== 1 ||
        !edit ||
        edit.span.length !== 0 ||
        edit.newText.replace(/\s/g, "") !== "," + name
      )
        return;
      // No new module, side effect, alias, deletion, stub, ignore or fix-all.
      const allowed = source.statements.some((s) => {
        if (
          !ts.isImportDeclaration(s) ||
          !ts.isStringLiteral(s.moduleSpecifier) ||
          !/^\.\/[\w.-]+(?:\/[\w.-]+)*$/.test(s.moduleSpecifier.text) ||
          s.moduleSpecifier.text.split("/").includes("..") ||
          s.importClause?.isTypeOnly
        )
          return false;
        const bindings = s.importClause?.namedBindings;
        return (
          bindings &&
          ts.isNamedImports(bindings) &&
          bindings.elements.some((b) => !b.isTypeOnly) &&
          edit.span.start > bindings.getStart(source) &&
          edit.span.start < bindings.end &&
          before.includes(s.getText(source))
        );
      });
      if (!allowed) return;
      const fixed =
        current.slice(0, edit.span.start) + edit.newText + current.slice(edit.span.start);
      return inspect(fixed).length ? undefined : fixed;
    } finally {
      state.service.dispose();
    }
  }

  async quickFix(
    worktreePath: string,
    input: {
      filePath: string;
      line: number;
      character: number;
      fixTitleMatch?: string;
    },
  ): Promise<RefactorResult> {
    const filePath = await resolveWorkspacePath(worktreePath, input.filePath);
    const state = await this.state(worktreePath);
    await this.refresh(state, filePath);
    const source = state.service.getProgram()?.getSourceFile(filePath);
    if (!source) {
      throw new Error(`TypeScript could not load ${input.filePath}`);
    }
    const position = ts.getPositionOfLineAndCharacter(source, input.line, input.character);
    const diagnostic = [
      ...state.service.getSyntacticDiagnostics(filePath),
      ...state.service.getSemanticDiagnostics(filePath),
    ].find((candidate) =>
      candidate.start === undefined
        ? false
        : position >= candidate.start && position <= candidate.start + (candidate.length ?? 0),
    );
    if (!diagnostic) {
      throw new Error("no diagnostic contains the requested position");
    }
    const fixes = state.service.getCodeFixesAtPosition(
      filePath,
      diagnostic.start ?? position,
      (diagnostic.start ?? position) + (diagnostic.length ?? 0),
      [diagnostic.code],
      {},
      {
        quotePreference: "double",
        importModuleSpecifierPreference: "relative",
      },
    );
    const fix = input.fixTitleMatch
      ? fixes.find((candidate) =>
          candidate.description.toLowerCase().includes(input.fixTitleMatch?.toLowerCase() ?? ""),
        )
      : fixes[0];
    if (!fix) {
      throw new Error(`no quick fix matched ${JSON.stringify(input.fixTitleMatch ?? "<first>")}`);
    }
    return this.buildRefactorPatch(worktreePath, state, fix.description, fix.changes);
  }
  private buildRefactorPatch(
    worktreePath: string,
    state: LanguageServiceState,
    title: string,
    changes: readonly ts.FileTextChanges[],
  ): RefactorResult {
    const grouped = new Map<string, ts.TextChange[]>();
    for (const change of changes) {
      grouped.set(change.fileName, [
        ...(grouped.get(change.fileName) ?? []),
        ...change.textChanges,
      ]);
    }
    const patches: string[] = [];
    const files: string[] = [];
    let count = 0;
    for (const [fileName, edits] of grouped) {
      const oldText = state.files.get(fileName) ?? ts.sys.readFile(fileName) ?? "";
      let newText = oldText;
      for (const edit of [...edits].sort((left, right) => right.span.start - left.span.start)) {
        newText =
          newText.slice(0, edit.span.start) +
          edit.newText +
          newText.slice(edit.span.start + edit.span.length);
        count += 1;
      }
      if (newText === oldText) {
        continue;
      }
      const file = relativePath(worktreePath, fileName);
      files.push(file);
      patches.push(createUnifiedPatch(`a/${file}`, `b/${file}`, oldText, newText));
    }
    if (patches.length === 0) {
      throw new Error("refactor produced no file changes");
    }
    return {
      title,
      patch: patches.join(""),
      files,
      changes: count,
    };
  }

  private async state(worktreePath: string, tracked?: string[]): Promise<LanguageServiceState> {
    const root = await fs.realpath(worktreePath);
    const existing = this.states.get(root);
    if (existing) {
      return existing;
    }
    const files = new Map<string, string>();
    for (const file of tracked ?? (await trackedSourceFiles(root))) {
      const absolute = await resolveWorkspacePath(root, file);
      files.set(absolute, await fs.readFile(absolute, "utf8"));
    }
    const options = compilerOptions(root);
    const versions = new Map<string, string>();
    for (const file of files.keys()) {
      versions.set(file, "1");
    }
    const host: ts.LanguageServiceHost = {
      getCompilationSettings: () => options,
      getScriptFileNames: () => [...files.keys()],
      getScriptVersion: (fileName) => versions.get(fileName) ?? "0",
      getScriptSnapshot: (fileName) => {
        const source = files.get(fileName);
        if (source !== undefined) {
          return ts.ScriptSnapshot.fromString(source);
        }
        if (!ts.sys.fileExists(fileName)) {
          return undefined;
        }
        return ts.ScriptSnapshot.fromString(ts.sys.readFile(fileName) ?? "");
      },
      getCurrentDirectory: () => root,
      getDefaultLibFileName: (compilerOptions) => ts.getDefaultLibFilePath(compilerOptions),
      fileExists: (fileName) => files.has(fileName) || ts.sys.fileExists(fileName),
      readFile: (fileName) => files.get(fileName) ?? ts.sys.readFile(fileName),
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    };
    const service = ts.createLanguageService(host, ts.createDocumentRegistry());
    const state = { service, files, versions };
    this.states.set(root, state);
    return state;
  }

  private async refresh(state: LanguageServiceState, filePath: string): Promise<void> {
    state.files.set(filePath, await fs.readFile(filePath, "utf8"));
    state.versions.set(filePath, String(Number(state.versions.get(filePath) ?? 0) + 1));
  }
}

function compilerOptions(root: string): ts.CompilerOptions {
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, "tsconfig.json");
  if (configPath) {
    const result = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!result.error) {
      return ts.parseJsonConfigFileContent(result.config, ts.sys, root).options;
    }
  }
  return {
    allowJs: true,
    checkJs: true,
    jsx: ts.JsxEmit.Preserve,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    target: ts.ScriptTarget.ES2023,
  };
}

function formatLocation(
  worktreePath: string,
  location: {
    fileName: string;
    textSpan: ts.TextSpan;
    kind: string;
    name: string;
  },
): SymbolLocation {
  const source = ts.sys.readFile(location.fileName) ?? "";
  const sourceFile = ts.createSourceFile(location.fileName, source, ts.ScriptTarget.Latest);
  const position = sourceFile.getLineAndCharacterOfPosition(location.textSpan.start);
  return {
    file: relativePath(worktreePath, location.fileName),
    line: position.line,
    character: position.character,
    kind: location.kind,
    name: location.name,
  };
}

function formatDiagnostic(worktreePath: string, diagnostic: ts.Diagnostic): DiagnosticResult {
  const file = diagnostic.file;
  const position =
    file && diagnostic.start !== undefined
      ? file.getLineAndCharacterOfPosition(diagnostic.start)
      : { line: 0, character: 0 };
  return {
    file: file ? relativePath(worktreePath, file.fileName) : "",
    line: position.line,
    character: position.character,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    category: diagnosticCategory(diagnostic.category),
    code: diagnostic.code,
  };
}

function diagnosticCategory(category: ts.DiagnosticCategory): DiagnosticResult["category"] {
  if (category === ts.DiagnosticCategory.Error) {
    return "error";
  }
  if (category === ts.DiagnosticCategory.Warning) {
    return "warning";
  }
  if (category === ts.DiagnosticCategory.Suggestion) {
    return "suggestion";
  }
  return "message";
}
