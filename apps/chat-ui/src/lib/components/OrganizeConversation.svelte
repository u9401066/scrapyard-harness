<!-- Scrapyard conversation actions for HF Chat UI, Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import { chatLabels } from "@scrapyard/client/presentation";
	import type { OrganizeSessionRequest } from "@scrapyard/protocol";
	import type { ConvSidebar } from "#lib/types/ConvSidebar";
	let {
		conv,
		action,
		submit,
		onclose,
	}: {
		conv: ConvSidebar;
		action: OrganizeSessionRequest["action"];
		submit: (id: string, change: OrganizeSessionRequest) => Promise<void>;
		onclose: () => void;
	} = $props();
	let dialog: HTMLDialogElement;
	let input = $state<HTMLInputElement>();
	let value = $state(""),
		busy = $state(false),
		error = $state("");
	async function save() {
		if (busy) return;
		error = "";
		busy = true;
		try {
			await submit(
				String(conv.id),
				action === "rename" ? { action, title: value.trim() } : { action }
			);
			onclose();
		} catch {
			error = "無法確認變更。請檢查連線後再試。";
			busy = false;
		}
	}
	onMount(() => {
		value = conv.title.slice(0, 120);
		dialog.showModal();
		if (action === "rename")
			requestAnimationFrame(() => {
				if (dialog.open && input) {
					input.focus();
					input.select();
				}
			});
		else if (action === "restore") void save();
	});
</script>

<dialog
	class="organize"
	aria-labelledby="organize-title"
	data-sy-shell
	bind:this={dialog}
	oncancel={(e) => {
		e.preventDefault();
		if (!busy) onclose();
	}}
>
	<form
		onsubmit={(e) => {
			e.preventDefault();
			void save();
		}}
	>
		<h2 id="organize-title">{chatLabels[action]}</h2>
		{#if action === "rename"}
			<label for="conversation-name">對話名稱</label>
			<input
				type="text"
				id="conversation-name"
				bind:this={input}
				bind:value
				maxlength="120"
				disabled={busy}
			/>
			<p>留空即可恢復自動標題。</p>
		{:else}
			<strong>{conv.title}</strong>
			<p>
				{action === "archive"
					? "將移到「已封存」。工作會繼續，紀錄與待核准項目都會保留。"
					: "將這段對話移回最近清單。"}
			</p>
		{/if}
		{#if error}<p role="alert">{error}</p>{/if}
		<div class="actions">
			<button type="button" onclick={onclose} disabled={busy}>取消</button>
			<button class="save" type="submit" disabled={busy}
				>{busy
					? "處理中…"
					: action === "rename"
						? "儲存名稱"
						: action === "archive"
							? "確認封存"
							: "還原對話"}</button
			>
		</div>
	</form>
</dialog>

<style>
	.organize {
		background: var(--sy-canvas);
		color: var(--sy-text);
		width: min(410px, calc(100vw - 32px));
		margin: auto;
		max-height: 90dvh;
		overflow: auto;
		border: 1px solid color-mix(in srgb, var(--sy-border) 60%, transparent);
		border-radius: 18px;
		padding: 23px;
		box-shadow: 0 18px 65px #0b18161f;
		font-size: 14px;
	}
	.organize::backdrop {
		background: #07181559;
	}
	h2 {
		font-size: 18px;
		font-weight: 650;
		margin-bottom: 18px;
	}
	label,
	strong {
		display: block;
		font-weight: 520;
		overflow-wrap: anywhere;
	}
	input {
		font-size: 16px;
		display: block;
		width: 100%;
		margin-top: 8px;
		padding: 9px 12px;
		border: 1px solid var(--sy-border);
		border-radius: 9px;
		background: transparent;
		outline-color: var(--sy-accent);
	}
	p {
		color: var(--sy-muted);
		line-height: 1.65;
		margin-top: 8px;
	}
	p[role="alert"] {
		color: var(--sy-error);
	}
	.actions {
		display: flex;
		gap: 8px;
		justify-content: flex-end;
		margin-top: 22px;
	}
	.actions button {
		border-radius: 9px;
		font-weight: 550;
		padding: 9px 15px;
		min-height: 40px;
	}
	.actions button:hover {
		background: #8882;
	}
	.actions .save {
		background: var(--sy-accent);
		color: var(--sy-canvas);
	}
	.actions .save:hover {
		background: color-mix(in srgb, var(--sy-accent) 84%, var(--sy-text));
	}
	button:disabled {
		opacity: 0.65;
	}
</style>
