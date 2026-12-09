import { promises as fs } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { resolveWorkspacePath, trackedSourceFiles } from "./workspace.js";

export type GraphRelation = "contains" | "imports" | "invokes" | "inherits";
export type GraphDirection = "in" | "out" | "both";

export type GraphNode = {
  id: string;
  kind: "file" | "class" | "function" | "method" | "interface";
  name: string;
  file: string;
  line: number;
  signature: string;
};

type GraphEdge = {
  source: string;
  target: string;
  relation: GraphRelation;
};

type DefinitionLocation = {
  id: string;
  file: string;
  symbol: string;
  node: ts.Node;
  source: ts.SourceFile;
};

export type GraphTraversal = {
  entity: GraphNode;
  text: string;
  visited: number;
  truncated: boolean;
};

export class RepositoryGraph {
  private readonly nodes = new Map<string, GraphNode>();
  private readonly edges: GraphEdge[] = [];
  private readonly symbols = new Map<string, GraphNode[]>();

  static async build(worktreePath: string): Promise<RepositoryGraph> {
    const graph = new RepositoryGraph();
    const files = await trackedSourceFiles(worktreePath);
    const definitions: DefinitionLocation[] = [];
    const sources = new Map<string, ts.SourceFile>();
    const relativeToFile = new Map<string, string>();
    for (const file of files) {
      const absolute = await resolveWorkspacePath(worktreePath, file);
      const text = await fs.readFile(absolute, "utf8");
      const source = ts.createSourceFile(
        absolute,
        text,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(file),
      );
      sources.set(file, source);
      relativeToFile.set(resolveCandidate(file), file);
      graph.addNode({
        id: `file:${file}`,
        kind: "file",
        name: file,
        file,
        line: 1,
        signature: file,
      });
      graph.collectDefinitions(file, source, definitions);
    }
    graph.indexSymbolDefinitions(definitions);
    graph.collectImports(files, sources, relativeToFile);
    graph.collectCallsAndInheritance(definitions);
    return graph;
  }

  searchEntity(query: string, maxResults = 20): GraphNode[] {
    const normalized = query.toLowerCase();
    return [...this.nodes.values()]
      .filter(
        (node) =>
          node.id.toLowerCase() === normalized ||
          node.name.toLowerCase() === normalized ||
          `${node.file}:${node.name}`.toLowerCase().includes(normalized),
      )
      .sort((left, right) => {
        const leftExact = left.name.toLowerCase() === normalized ? 0 : 1;
        const rightExact = right.name.toLowerCase() === normalized ? 0 : 1;
        return leftExact - rightExact || left.name.localeCompare(right.name);
      })
      .slice(0, maxResults);
  }

  traverse(
    query: string,
    options: {
      direction: GraphDirection;
      hops: number;
      relations: GraphRelation[];
      maxNodes?: number;
    },
  ): GraphTraversal {
    const entity = this.searchEntity(query, 1)[0];
    if (!entity) {
      throw new Error(`graph entity ${JSON.stringify(query)} was not found`);
    }
    const maxNodes = options.maxNodes ?? 120;
    const visited = new Set<string>();
    const lines: string[] = [];
    const walk = (
      node: GraphNode,
      depth: number,
      via: { relation: GraphRelation; direction: "in" | "out" } | undefined,
    ): void => {
      if (visited.size >= maxNodes || visited.has(`${node.id}:${depth}`)) {
        return;
      }
      visited.add(`${node.id}:${depth}`);
      const prefix = "  ".repeat(depth);
      lines.push(
        `${prefix}${depth === 0 ? nodeLabel(node) : `- [${via?.relation}:${via?.direction}] ${nodeLabel(node)}`}`,
      );
      if (depth >= options.hops) {
        return;
      }
      for (const edge of this.edgesFor(node.id, options)) {
        const next = this.nodes.get(edge.direction === "out" ? edge.edge.target : edge.edge.source);
        if (next) {
          walk(next, depth + 1, {
            relation: edge.edge.relation,
            direction: edge.direction,
          });
        }
      }
    };
    walk(entity, 0, undefined);
    return {
      entity,
      text: lines.join("\n"),
      visited: visited.size,
      truncated: visited.size >= maxNodes,
    };
  }

  getEntity(id: string): GraphNode | undefined {
    return this.nodes.get(id);
  }

  private collectDefinitions(
    file: string,
    source: ts.SourceFile,
    definitions: DefinitionLocation[],
  ): void {
    const visit = (node: ts.Node, parentClass?: GraphNode): void => {
      let graphNode: GraphNode | undefined;
      const name = declarationName(node);
      if (name) {
        const kind = graphKind(node);
        if (kind) {
          graphNode = {
            id: `${kind}:${file}:${name}:${lineOf(source, node)}`,
            kind,
            name,
            file,
            line: lineOf(source, node),
            signature: firstLine(node.getText(source)),
          };
          this.addNode(graphNode);
          this.addEdge({
            source: parentClass?.id ?? `file:${file}`,
            target: graphNode.id,
            relation: "contains",
          });
          definitions.push({
            id: graphNode.id,
            file,
            symbol: name,
            node,
            source,
          });
        }
      }
      const nextParent = graphNode?.kind === "class" ? graphNode : parentClass;
      ts.forEachChild(node, (child) => visit(child, nextParent));
    };
    ts.forEachChild(source, visit);
  }

  private collectImports(
    files: string[],
    sources: Map<string, ts.SourceFile>,
    relativeToFile: Map<string, string>,
  ): void {
    const known = new Set(files);
    for (const [file, source] of sources) {
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
          continue;
        }
        const specifier = statement.moduleSpecifier.text;
        if (!specifier.startsWith(".")) {
          continue;
        }
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        const target =
          [
            base,
            `${base}.ts`,
            `${base}.tsx`,
            `${base}.js`,
            `${base}.jsx`,
            `${base}/index.ts`,
            `${base}/index.tsx`,
            `${base}/index.js`,
          ].find((candidate) => known.has(candidate)) ?? relativeToFile.get(resolveCandidate(base));
        if (target) {
          this.addEdge({
            source: `file:${file}`,
            target: `file:${target}`,
            relation: "imports",
          });
        }
      }
    }
  }

  private collectCallsAndInheritance(definitions: DefinitionLocation[]): void {
    for (const definition of definitions) {
      if (definition.node.kind === ts.SyntaxKind.ClassDeclaration) {
        const classNode = definition.node as ts.ClassDeclaration;
        for (const heritage of classNode.heritageClauses ?? []) {
          for (const type of heritage.types) {
            this.connectNamedTargets(
              definition.id,
              type.expression.getText(definition.source),
              "inherits",
            );
          }
        }
      }
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const callee = callName(node.expression);
          if (callee) {
            this.connectNamedTargets(definition.id, callee, "invokes");
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(definition.node);
    }
  }

  private connectNamedTargets(source: string, symbol: string, relation: GraphRelation): void {
    const targets = this.symbols.get(symbol) ?? [];
    const localFile = this.nodes.get(source)?.file;
    const selected =
      targets.filter((target) => target.file === localFile).slice(0, 1) ?? targets.slice(0, 3);
    const actual = selected.length > 0 ? selected : targets.slice(0, 3);
    for (const target of actual) {
      if (target.id !== source) {
        this.addEdge({ source, target: target.id, relation });
      }
    }
  }

  private indexSymbolDefinitions(definitions: DefinitionLocation[]): void {
    for (const definition of definitions) {
      const node = this.nodes.get(definition.id);
      if (node) {
        const existing = this.symbols.get(definition.symbol) ?? [];
        this.symbols.set(definition.symbol, [...existing, node]);
      }
    }
  }

  private addNode(node: GraphNode): void {
    this.nodes.set(node.id, node);
  }

  private addEdge(edge: GraphEdge): void {
    if (
      !this.edges.some(
        (candidate) =>
          candidate.source === edge.source &&
          candidate.target === edge.target &&
          candidate.relation === edge.relation,
      )
    ) {
      this.edges.push(edge);
    }
  }

  private edgesFor(
    nodeId: string,
    options: {
      direction: GraphDirection;
      relations: GraphRelation[];
    },
  ): { edge: GraphEdge; direction: "in" | "out" }[] {
    const result: { edge: GraphEdge; direction: "in" | "out" }[] = [];
    for (const edge of this.edges) {
      if (!options.relations.includes(edge.relation)) {
        continue;
      }
      if ((options.direction === "out" || options.direction === "both") && edge.source === nodeId) {
        result.push({ edge, direction: "out" });
      }
      if ((options.direction === "in" || options.direction === "both") && edge.target === nodeId) {
        result.push({ edge, direction: "in" });
      }
    }
    return result.sort(
      (left, right) =>
        left.edge.relation.localeCompare(right.edge.relation) ||
        left.direction.localeCompare(right.direction),
    );
  }
}

function declarationName(node: ts.Node): string | undefined {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isMethodDeclaration(node)
  ) {
    return node.name?.getText();
  }
  return undefined;
}

function graphKind(node: ts.Node): GraphNode["kind"] | undefined {
  if (ts.isClassDeclaration(node)) {
    return "class";
  }
  if (ts.isFunctionDeclaration(node)) {
    return "function";
  }
  if (ts.isMethodDeclaration(node)) {
    return "method";
  }
  if (ts.isInterfaceDeclaration(node)) {
    return "interface";
  }
  return undefined;
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function callName(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  return undefined;
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx") || file.endsWith(".jsx")) {
    return ts.ScriptKind.TSX;
  }
  if (file.endsWith(".ts")) {
    return ts.ScriptKind.TS;
  }
  return ts.ScriptKind.JS;
}

function resolveCandidate(file: string): string {
  return file.replace(/\.(?:tsx?|jsx?)$/, "");
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0]?.trim().replace(/\{$/, "").slice(0, 180) ?? "";
}

function nodeLabel(node: GraphNode): string {
  return `${node.kind} ${node.name} [${node.file}:${node.line}]`;
}
