import * as ts from "typescript";

export type EntityMergeConflict = {
  key: string;
  kind: string;
  reason: string;
};

export type EntityMergeResult = {
  ok: boolean;
  text: string | null;
  conflicts: EntityMergeConflict[];
  mergedEntities: number;
};

type SourceEntity = {
  key: string;
  kind: string;
  name: string;
  text: string;
  canonical: string;
};

export function mergeTypeScriptEntities(
  fileName: string,
  baseText: string,
  leftText: string,
  rightText: string,
): EntityMergeResult {
  const base = parseEntities(fileName, baseText);
  const left = parseEntities(fileName, leftText);
  const right = parseEntities(fileName, rightText);
  const baseMap = new Map(base.entities.map((entity) => [entity.key, entity]));
  const leftMap = new Map(left.entities.map((entity) => [entity.key, entity]));
  const rightMap = new Map(right.entities.map((entity) => [entity.key, entity]));
  const keys = [
    ...base.order,
    ...left.order.filter((key) => !baseMap.has(key)),
    ...right.order.filter((key) => !baseMap.has(key) && !leftMap.has(key)),
  ];
  const merged = new Map<string, SourceEntity>();
  const conflicts: EntityMergeConflict[] = [];

  for (const key of new Set(keys)) {
    const baseEntity = baseMap.get(key);
    const leftEntity = leftMap.get(key);
    const rightEntity = rightMap.get(key);
    if (!baseEntity) {
      if (leftEntity && rightEntity) {
        if (leftEntity.canonical === rightEntity.canonical) {
          merged.set(key, leftEntity);
        } else {
          conflicts.push({
            key,
            kind: leftEntity.kind,
            reason: "both sides added different definitions for the same entity",
          });
        }
      } else {
        const added = leftEntity ?? rightEntity;
        if (added) {
          merged.set(key, added);
        }
      }
      continue;
    }
    const leftSame = !leftEntity || leftEntity.canonical === baseEntity.canonical;
    const rightSame = !rightEntity || rightEntity.canonical === baseEntity.canonical;
    if (!leftEntity && !rightEntity) {
      continue;
    }
    if (leftSame) {
      if (rightEntity) {
        merged.set(key, rightEntity);
      }
      continue;
    }
    if (rightSame) {
      if (leftEntity) {
        merged.set(key, leftEntity);
      }
      continue;
    }
    if (leftEntity && rightEntity && leftEntity.canonical === rightEntity.canonical) {
      merged.set(key, leftEntity);
      continue;
    }
    if (leftEntity && rightEntity && leftEntity.kind === "class" && rightEntity.kind === "class") {
      const classMerge = mergeClassEntity(baseEntity, leftEntity, rightEntity);
      if (classMerge.entity) {
        merged.set(key, classMerge.entity);
      } else {
        conflicts.push({
          key,
          kind: "class",
          reason: classMerge.conflicts.join("; "),
        });
      }
      continue;
    }
    conflicts.push({
      key,
      kind: baseEntity.kind,
      reason: "both sides changed the same entity differently",
    });
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      text: null,
      conflicts,
      mergedEntities: merged.size,
    };
  }
  const output = [...base.order, ...keys.filter((key) => !baseMap.has(key))]
    .filter((key, index, all) => all.indexOf(key) === index)
    .map((key) => merged.get(key))
    .filter((entity): entity is SourceEntity => entity !== undefined)
    .map((entity) => entity.text.trim())
    .join("\n\n");
  return {
    ok: true,
    text: `${output}\n`,
    conflicts: [],
    mergedEntities: merged.size,
  };
}

function mergeClassEntity(
  base: SourceEntity,
  left: SourceEntity,
  right: SourceEntity,
): { entity: SourceEntity; conflicts: [] } | { entity: null; conflicts: string[] } {
  const baseMembers = parseClassMembers(base);
  const leftMembers = parseClassMembers(left);
  const rightMembers = parseClassMembers(right);
  const baseMap = new Map(baseMembers.entities.map((entity) => [entity.key, entity]));
  const leftMap = new Map(leftMembers.entities.map((entity) => [entity.key, entity]));
  const rightMap = new Map(rightMembers.entities.map((entity) => [entity.key, entity]));
  const keys = [
    ...baseMembers.order,
    ...leftMembers.order.filter((key) => !baseMap.has(key)),
    ...rightMembers.order.filter((key) => !baseMap.has(key) && !leftMap.has(key)),
  ];
  const merged: SourceEntity[] = [];
  const conflicts: string[] = [];
  for (const key of new Set(keys)) {
    const baseMember = baseMap.get(key);
    const leftMember = leftMap.get(key);
    const rightMember = rightMap.get(key);
    if (!baseMember) {
      if (leftMember && rightMember && leftMember.canonical !== rightMember.canonical) {
        conflicts.push(`both sides added member ${key} differently`);
      } else if (leftMember || rightMember) {
        merged.push((leftMember ?? rightMember) as SourceEntity);
      }
      continue;
    }
    if (!leftMember && !rightMember) {
      continue;
    }
    const leftSame = !leftMember || leftMember.canonical === baseMember.canonical;
    const rightSame = !rightMember || rightMember.canonical === baseMember.canonical;
    if (leftSame) {
      if (rightMember) merged.push(rightMember);
      continue;
    }
    if (rightSame) {
      if (leftMember) merged.push(leftMember);
      continue;
    }
    if (leftMember && rightMember && leftMember.canonical === rightMember.canonical) {
      merged.push(leftMember);
      continue;
    }
    conflicts.push(`member ${key} changed differently on both sides`);
  }
  if (conflicts.length > 0) {
    return { entity: null, conflicts };
  }
  const shell = left.name ? leftMembers : baseMembers;
  const text = `${shell.prefix}${merged
    .map((member) => `\n${indent(member.text, 2)}`)
    .join("")}\n}`;
  const canonical = canonicalText(text);
  return {
    entity: {
      ...left,
      text,
      canonical,
    },
    conflicts: [],
  };
}

function parseEntities(
  fileName: string,
  text: string,
): { entities: SourceEntity[]; order: string[] } {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(fileName),
  );
  const entities: SourceEntity[] = [];
  for (const statement of source.statements) {
    const sourceText = statement.getText(source);
    const entity = sourceEntity(statement, source, sourceText);
    if (entity) {
      entities.push(entity);
    }
  }
  return { entities, order: entities.map((entity) => entity.key) };
}

function parseClassMembers(entity: SourceEntity): {
  entities: SourceEntity[];
  order: string[];
  prefix: string;
} {
  const source = ts.createSourceFile(
    "Class.ts",
    entity.text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declaration = source.statements.find(ts.isClassDeclaration);
  if (!declaration) {
    return { entities: [], order: [], prefix: entity.text };
  }
  const open = entity.text.indexOf("{");
  const prefix = open >= 0 ? entity.text.slice(0, open + 1) : "";
  const entities = declaration.members
    .map((member) => sourceEntity(member, source, member.getText(source)))
    .filter((member): member is SourceEntity => member !== null);
  return { entities, order: entities.map((member) => member.key), prefix };
}

function sourceEntity(node: ts.Node, source: ts.SourceFile, text: string): SourceEntity | null {
  if (ts.isImportDeclaration(node)) {
    return {
      key: `import:${canonicalText(text)}`,
      kind: "import",
      name: node.moduleSpecifier.getText(source),
      text,
      canonical: canonicalText(text),
    };
  }
  const name =
    (ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isMethodDeclaration(node)) &&
    node.name
      ? node.name.getText(source)
      : null;
  if (!name) {
    return {
      key: `opaque:${hash(canonicalText(text))}`,
      kind: "opaque",
      name: "opaque",
      text,
      canonical: canonicalText(text),
    };
  }
  const kind = ts.isClassDeclaration(node)
    ? "class"
    : ts.isMethodDeclaration(node)
      ? "method"
      : ts.isFunctionDeclaration(node)
        ? "function"
        : ts.isInterfaceDeclaration(node)
          ? "interface"
          : ts.isTypeAliasDeclaration(node)
            ? "type"
            : "enum";
  return {
    key: `${kind}:${name}`,
    kind,
    name,
    text,
    canonical: canonicalText(text),
  };
}

function indent(value: string, spaces: number): string {
  const prefix = " ".repeat(spaces);
  return value
    .split("\n")
    .map((line) => `${prefix}${line.trimStart()}`)
    .join("\n");
}

function canonicalText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function hash(text: string): string {
  let value = 2166136261;
  for (const character of text) {
    value ^= character.charCodeAt(0);
    value = Math.imul(value, 16777619);
  }
  return (value >>> 0).toString(16);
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
