<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import ScrapyardLinks from "./ScrapyardLinks.svelte";
	import { switchTheme } from "#lib/switchTheme";
	import { base } from "#lib/base";
	import Theme from "~icons/lucide/sun-moon";
	import Forget from "~icons/lucide/log-out";
</script>

<div class="px-1 pt-1 text-sm">
	<ScrapyardLinks compact />
	<div class="flex items-center justify-between gap-2 text-xs">
		<button type="button" class="flex items-center gap-1.5 px-1 py-2" onclick={() => switchTheme()}
			><Theme />切換明暗</button
		>
		<a class="underline" href={base + "/orca/licenses.txt"} target="_blank" rel="noreferrer"
			>Orca 授權</a
		>
		<form
			method="post"
			action={base + "/workspaces/logout"}
			onsubmit={(event) => {
				if (!confirm("忘記此瀏覽器後，需要重新配對。確定要繼續嗎？")) event.preventDefault();
			}}
		>
			<button class="grid size-8 place-items-center" aria-label="忘記此瀏覽器" title="忘記此瀏覽器"
				><Forget /></button
			>
		</form>
	</div>
</div>

<style>
	div :global(.compact .links a) {
		font-size: 0.78rem;
		gap: 5px !important;
	}
	div :global(.compact .links) {
		flex: 1;
		justify-content: space-between;
	}
</style>
