// SPDX-License-Identifier: Apache-2.0
import type { ToolObservation } from "@scrapyard/kernel";
import { portableProjectPath } from "@scrapyard/protocol";
import { isSensitiveFile } from "../code-search/workspace.js";
import type { AgentToolDescriptor } from "./types.js";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function pin(schema: unknown, value: string) {
  if (
    !object(schema) ||
    schema.type !== "string" ||
    (schema.const !== undefined && schema.const !== value) ||
    (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.includes(value)))
  )
    throw Error("Unusable draft tool constraint");
  return { ...schema, enum: [value] };
}

// Only advertise operations already granted by the host. This is a projection
// for the model, never a rewrite of its arguments or the actual policy check.
export function draftTools(
  role: "coder" | "verifier",
  tools: readonly AgentToolDescriptor[],
  file: string,
  observations?: readonly ToolObservation[],
) {
  if (!portableProjectPath(file) || isSensitiveFile(file) || !/^[\w./-]+\.ts$/.test(file))
    throw Error("Invalid pinned TypeScript file");
  const scoped = tools.map((tool) => {
    const read = tool.name === "filesystem.read_file";
    const symbol = tool.name === "code_search.read_symbol";
    const patch = tool.name === "apply_patch";
    const git = tool.name === "git.status" || tool.name === "git.diff";
    if (
      (role !== "coder" && role !== "verifier") ||
      (!read && !symbol && !patch && !git) ||
      (patch && role !== "coder") ||
      (git && role !== "verifier") ||
      tool.readOnly === patch
    )
      throw Error("Invalid draft tool role");
    const schema = tool.inputSchema;
    if (!schema || schema.type !== "object" || !object(schema.properties))
      throw Error("Missing draft tool schema");
    const properties = { ...schema.properties };
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    let description = tool.description;
    if (git) {
      if (required.size) throw Error("Unexpected required Git arguments");
      return { ...tool, inputSchema: { ...schema, properties: {}, additionalProperties: false } };
    }
    const key = read ? "path" : "filePath";
    properties[key] = pin(properties[key], file);
    required.add(key);
    if (read) {
      for (const name of ["query", "offset", "limit"]) delete properties[name];
      description =
        "Read the approved file. Omit line numbers for an exact patch. Do not read another file.";
    }
    if (patch) {
      properties.action = pin(properties.action, "update");
      if (!object(properties.patch)) throw Error("Missing draft patch schema");
      properties.patch = {
        ...properties.patch,
        description:
          "A multiline patch. Separate the markers and source lines with line feeds (LF), never a literal backslash followed by n. Escape each line break exactly once in JSON.",
      };
      // Prefer a unique hunk. The worker independently checks that the
      // resulting change stays inside the named function body.
      delete properties.targetSymbol;
      required.add("patch");
    }
    return {
      ...tool,
      description: description + " The only allowed " + key + " is " + file + ".",
      inputSchema: { ...schema, properties, required: [...required], additionalProperties: false },
    };
  });

  if (role !== "coder" || !observations) return scoped;
  const read = scoped.find((tool) => tool.name === "filesystem.read_file");
  const edit = scoped.find((tool) => tool.name === "apply_patch");
  if (!read || !edit) return scoped;
  if (!observations.length) return [read];
  const [first] = observations;
  if (
    observations.length === 1 &&
    first?.name === read.name &&
    first.ok &&
    !first.error &&
    first.arguments?.path === file &&
    typeof first.output === "string" &&
    first.output.trim() &&
    first.output.length <= 8000
  )
    return [edit];
  return scoped;
}
