<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { page } from "$app/state";
	import type { IdePresence } from "@scrapyard/protocol";
	import { uuid } from "zod";
	import Editor from "~icons/lucide/monitor";
	import External from "~icons/lucide/arrow-up-right";

	let {
		session,
		ide,
		offline = false,
	}: { session: string; ide?: IdePresence; offline?: boolean } = $props();

	const identifier = uuid();
	const handoff = $derived.by(() => {
		// Use only the server-published canonical endpoint, never URL parameters or browser credentials.
		const endpoint = page.data?.publicIdeUrl;
		if (!identifier.safeParse(session).success || !endpoint || !URL.canParse(endpoint)) return;
		const url = new URL(endpoint);
		const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (
			endpoint !== url.origin + "/v1/ws" ||
			(url.protocol !== "wss:" && !(local && url.protocol === "ws:"))
		)
			return;
		return (
			"://scrapyard.scrapyard-vscode-client/conversation?" +
			new URLSearchParams({ server: endpoint, session })
		);
	});
	const status = $derived.by(() => {
		if (offline) return "IDE 狀態未知，連線中斷";
		if (!ide) return "IDE 待同步";
		if (!ide.viewers) return "IDE 未連接";
		if (ide.node) return ide.node === "remote" ? "遠端 IDE 已連接工作樹" : "本機 IDE 已連接工作樹";
		if (ide.remoteViewers === 0) return "本機 IDE 檢視對話中";
		if (ide.remoteViewers === ide.viewers) return "遠端 IDE 檢視對話中";
		return "本機與遠端 IDE 檢視對話中";
	});
</script>

<div class="ide">
	<span role="status" aria-atomic="true" class:online={!offline && !!ide?.viewers}>
		<Editor />
		{status}
		{#if !offline && ide && ide.viewers > 1}
			<span
				class="count"
				title={"本機 " + (ide.viewers - ide.remoteViewers) + "，遠端 " + ide.remoteViewers}
			>
				· {ide.viewers} 個連線<span class="sr-only">，其中 {ide.remoteViewers} 個遠端</span>
			</span>
		{/if}
	</span>
	{#if handoff}
		<div class="actions" role="group" aria-label="在編輯器接續此對話">
			<a href={"vscode" + handoff} aria-label="在 VS Code 接續" title="在 VS Code 接續此對話">
				VS Code 接續<External />
			</a>
			<a
				href={"vscode-insiders" + handoff}
				aria-label="在 Insiders 接續"
				title="在 VS Code Insiders 接續此對話"
			>
				Insiders<External />
			</a>
		</div>
	{/if}
</div>

<style>
	.ide,
	[role="status"],
	.actions,
	a {
		display: flex;
		align-items: center;
		gap: 5px;
	}
	.ide {
		flex: none;
		flex-wrap: wrap;
		min-height: 32px;
		padding: 0 clamp(10px, 2vw, 24px);
		color: var(--sy-muted);
		border-bottom: 1px solid color-mix(in srgb, var(--sy-border) 44%, transparent);
		font-size: 0.8125rem;
	}
	.online :global(svg) {
		color: var(--sy-accent);
	}
	.count {
		font-variant-numeric: tabular-nums;
		font-weight: 600;
	}
	.actions {
		margin-left: auto;
	}
	a {
		color: var(--sy-text);
		padding: 0 5px;
		min-height: 32px;
		gap: 2px;
	}
	a:hover,
	a:focus-visible {
		color: var(--sy-accent);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	@media (max-width: 430px) {
		.ide {
			font-size: 0.75rem;
		}
		a {
			min-height: 38px;
		}
		a :global(svg) {
			display: none;
		}
		.count {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
</style>
