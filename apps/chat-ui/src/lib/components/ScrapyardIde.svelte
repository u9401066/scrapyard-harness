<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { page } from "$app/state";
	import type { IdePresence } from "@scrapyard/protocol";
	import { uuid } from "zod";
	import Editor from "~icons/lucide/monitor";
	import External from "~icons/lucide/arrow-up-right";
	import Expand from "~icons/lucide/chevron-down";
	import Network from "~icons/lucide/network";
	import ScrapyardNodePanel from "./ScrapyardNodePanel.svelte";

	let {
		session,
		ide,
		api,
		onfleet,
		offline = false,
	}: {
		session: string;
		ide?: IdePresence;
		api?: (path: string, body: object) => Promise<unknown>;
		onfleet?: () => void;
		offline?: boolean;
	} = $props();
	const panelId = $props.id();
	let expanded = $state(false);
	export function showNodes() {
		expanded = true;
	}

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
		if (ide.pool && ide.pool.length > 1) {
			const mixed = ide.pool.some((node) => node.location !== ide.node);
			const scope = mixed ? "本機與遠端" : ide.node === "local" ? "本機" : "遠端";
			return `${scope} · ${ide.pool.length} 個 IDE 節點`;
		}
		if (ide.node) return ide.node === "remote" ? "遠端 IDE 已連接工作樹" : "本機 IDE 已連接工作樹";
		if (ide.remoteViewers === 0) return "本機 IDE 檢視對話中";
		if (ide.remoteViewers === ide.viewers) return "遠端 IDE 檢視對話中";
		return "本機與遠端 IDE 檢視對話中";
	});
</script>

<div class="ide" class:active={!!session}>
	{#if session}
		<button
			type="button"
			class="toggle"
			aria-expanded={expanded}
			aria-controls={panelId}
			aria-label="IDE 節點與診斷"
			title="IDE 節點與診斷"
			onclick={() => (expanded = !expanded)}
		>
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
			<Expand class="chevron" />
		</button>
	{/if}
	{#if onfleet}
		<button
			class="fleet"
			type="button"
			aria-label="IDE 節點中心"
			aria-haspopup="dialog"
			title="IDE 節點中心"
			onclick={onfleet}><Network /><span>IDE 節點中心</span></button
		>
	{/if}
	{#if handoff}
		<div class="actions" role="group" aria-label="在編輯器接續此對話">
			<a href={"vscode" + handoff} aria-label="在 VS Code 接續" title="在 VS Code 接續此對話">
				VS Code<span> 接續</span><External />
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
{#if session}{#key session}
		<ScrapyardNodePanel id={panelId} {session} {api} {expanded} ide={offline ? undefined : ide} />
	{/key}{/if}

<style>
	.ide,
	.toggle,
	.fleet,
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
	.toggle,
	.fleet {
		background: none;
		border: 0;
		min-height: 32px;
		padding: 0;
		cursor: pointer;
		color: inherit;
		font: inherit;
	}
	.fleet {
		color: var(--sy-accent);
		min-width: 32px;
		justify-content: center;
		padding-inline: 6px;
		border-radius: 6px;
	}
	.fleet:hover,
	.fleet:focus-visible {
		background: color-mix(in srgb, currentColor 9%, transparent);
	}
	.toggle[aria-expanded="true"] :global(.chevron) {
		transform: rotate(180deg);
	}
	.toggle:hover,
	.toggle[aria-expanded="true"] {
		color: var(--sy-text);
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
	@media (max-width: 550px) {
		.active .fleet span,
		.count {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
		}
	}
	@media (max-width: 430px) {
		.ide {
			font-size: 0.75rem;
			gap: 2px;
			flex-wrap: nowrap;
		}
		.actions {
			gap: 0;
			flex: none;
		}
		.toggle {
			min-width: 0;
			gap: 2px;
		}
		[role="status"] {
			white-space: nowrap;
			display: block;
			overflow: hidden;
			text-overflow: ellipsis;
		}
		a {
			padding-inline: 3px;
		}
		a,
		.fleet,
		.toggle {
			min-height: 38px;
		}
		a span,
		a :global(svg),
		[role="status"] :global(svg) {
			display: none;
		}
	}
	@media (max-width: 350px) {
		.ide {
			padding-inline: 5px;
		}
	}
</style>
