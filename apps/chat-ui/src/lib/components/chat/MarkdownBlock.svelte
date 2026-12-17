<!-- Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0). -->
<script lang="ts">
	import type { Token } from "#lib/utils/markedLight";
	import CodeBlock from "../CodeBlock.svelte";

	interface Props {
		tokens: Token[];
		loading?: boolean;
	}

	let { tokens, loading = false }: Props = $props();

	// Derive rendered tokens for memoization
	const renderedTokens = $derived(tokens);
</script>

{#each renderedTokens as token}
	{#if token.type === "text"}
		{@html token.html}
	{:else if token.type === "code"}
		<CodeBlock
			language={token.lang}
			code={token.code}
			rawCode={token.rawCode}
			loading={loading && !token.isClosed}
		/>
	{/if}
{/each}
