import type { ToolScope } from "@scrapyard/plugins";
import { type IdeQuery, ideQuerySchema } from "@scrapyard/protocol";
import type { ExternalCapabilityProvider } from "../plugins/core-plugins.js";

export type LspProviderDefinition = {
  id: string;
  kind: "vscode-node" | "stdio";
  languages: string[];
  operations: IdeQuery["operation"][];
  priority: number;
};

export type LspProvider = LspProviderDefinition & {
  invoke(query: IdeQuery, scope: ToolScope, context: { language?: string }): Promise<unknown>;
  close?(): Promise<void>;
};

export class LspProviderRegistry implements ExternalCapabilityProvider {
  private readonly providers = new Map<string, LspProvider>();

  register(provider: LspProvider): void {
    if (this.providers.has(provider.id)) {
      throw new Error(`duplicate LSP provider ${JSON.stringify(provider.id)}`);
    }
    this.providers.set(provider.id, provider);
  }

  catalog(): LspProviderDefinition[] {
    return [...this.providers.values()]
      .map(({ id, kind, languages, operations, priority }) => ({
        id,
        kind,
        languages,
        operations,
        priority,
      }))
      .sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id));
  }

  async call(
    capability: "lsp" | "mcp",
    method: string,
    parameters: Record<string, unknown>,
    scope: ToolScope,
  ): Promise<unknown> {
    if (capability !== "lsp") {
      throw new Error("LSP provider registry cannot execute MCP capabilities");
    }
    const providerId = typeof parameters.provider === "string" ? parameters.provider : undefined;
    const language = typeof parameters.language === "string" ? parameters.language : undefined;
    const queryInput: Record<string, unknown> = {
      operation: method,
    };
    for (const [key, value] of Object.entries(parameters)) {
      if (key !== "provider" && key !== "language") {
        queryInput[key] = value;
      }
    }
    const query = ideQuerySchema.parse(queryInput);
    const provider = this.select(query, providerId, language);
    return provider.invoke(query, scope, language ? { language } : {});
  }

  async close(): Promise<void> {
    await Promise.all([...this.providers.values()].map(async (provider) => provider.close?.()));
  }

  private select(
    query: IdeQuery,
    providerId: string | undefined,
    language: string | undefined,
  ): LspProvider {
    const candidates = [...this.providers.values()]
      .filter(
        (provider) =>
          (!providerId || provider.id === providerId) &&
          provider.operations.includes(query.operation) &&
          (!language || provider.languages.includes("*") || provider.languages.includes(language)),
      )
      .sort((left, right) => left.priority - right.priority);
    const provider = candidates[0];
    if (!provider) {
      throw new Error(
        `no LSP provider supports ${query.operation}${language ? ` for ${language}` : ""}`,
      );
    }
    return provider;
  }
}
