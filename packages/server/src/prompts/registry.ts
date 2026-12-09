import { readFileSync } from "node:fs";
import path from "node:path";
import type { LoadedAgentPlugin } from "@scrapyard/plugins";

export type PromptRecord = {
  id: string;
  name: string;
  plugin: string;
  path: string;
};

export class PromptRegistry {
  private readonly prompts = new Map<string, PromptRecord & { content: string }>();

  registerPlugin(plugin: LoadedAgentPlugin): void {
    const extension = plugin.harnessExtension;
    if (!extension) {
      return;
    }
    for (const promptPath of extension.promptPaths) {
      const name = path.basename(promptPath, path.extname(promptPath));
      const id = `${plugin.manifest.name}/${name}`;
      if (this.prompts.has(id)) {
        throw new Error(`duplicate prompt ${JSON.stringify(id)}`);
      }
      this.prompts.set(id, {
        id,
        name,
        plugin: plugin.manifest.name,
        path: promptPath,
        content: readFileSync(promptPath, "utf8").trim(),
      });
    }
  }

  list(): PromptRecord[] {
    return [...this.prompts.values()].map(({ id, name, plugin, path: promptPath }) => ({
      id,
      name,
      plugin,
      path: promptPath,
    }));
  }

  activate(id: string): PromptRecord & { content: string } {
    const prompt = this.prompts.get(id);
    if (!prompt) {
      throw new Error(`prompt ${JSON.stringify(id)} is not installed`);
    }
    return prompt;
  }
}
