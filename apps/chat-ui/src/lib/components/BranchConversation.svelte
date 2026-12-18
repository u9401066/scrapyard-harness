<!-- Scrapyard local adaptation for Hugging Face Chat UI, Apache-2.0. -->
<script lang="ts">
	import { onMount } from "svelte";
	import type { BranchSessionRequest } from "@scrapyard/protocol";
	import BranchIcon from "~icons/lucide/git-branch-plus";
	let {
		request,
		excerpt,
		onconfirm,
		oncancel,
	}: {
		request: BranchSessionRequest;
		excerpt: string;
		onconfirm: (request: BranchSessionRequest) => Promise<void>;
		oncancel: () => void;
	} = $props();
	const labels = {
		edit: ["編輯訊息", "帶到新草稿", "在新對話修改這則提問，按送出後才會請模型回答。"],
		regenerate: [
			"重新生成",
			"重新生成回答",
			"使用原提問和先前的對話，請聊天模型在新分支回答一次。",
		],
		branch: ["從這裡分支", "建立分支", "保留截至這則訊息的對話內容，從新分支繼續。"],
	};
	const words = $derived(labels[request.action]);
	let dialog: HTMLDialogElement;
	let saving = $state(false),
		failed = $state(false);
	onMount(() => dialog.showModal());
	async function confirm() {
		if (saving) return;
		saving = true;
		failed = false;
		try {
			await onconfirm(request);
		} catch {
			failed = true;
		} finally {
			saving = false;
		}
	}
</script>

<dialog
	data-sy-shell
	aria-labelledby="branch-header"
	bind:this={dialog}
	oncancel={(e) => {
		e.preventDefault();
		if (!saving) oncancel();
	}}
>
	<h2 id="branch-header"><BranchIcon />{words[0]}</h2>
	<blockquote>{excerpt}</blockquote>
	<p>{words[2]}</p>
	<p class="note">
		只複製最近 50 則以內的文字，最多 64,000 字元。附件、原稿、專案和授權留在原對話，不會重跑工具。
	</p>
	{#if failed}<p role="alert">無法確認分支狀態。可重試原請求或回到對話清單查看。</p>{/if}
	<footer>
		<button disabled={saving} onclick={oncancel}>取消</button><button
			class="primary"
			disabled={saving}
			onclick={confirm}>{saving ? "建立中…" : failed ? "重試建立分支" : words[1]}</button
		>
	</footer>
</dialog>

<style>
	dialog {
		background: var(--sy-canvas);
		color: var(--sy-text);
		font-size: 15px;
		margin: auto;
		border: 1px solid color-mix(in srgb, var(--sy-border) 52%, transparent);
		border-radius: 18px;
		width: min(445px, calc(100vw - 32px));
		max-height: 90dvh;
		overflow: auto;
		box-shadow: 0 20px 60px #0b18161c;
		padding: 24px;
		line-height: 1.65;
	}
	dialog::backdrop {
		background: #07181559;
	}
	h2 {
		display: flex;
		align-items: center;
		gap: 9px;
		font-weight: 650;
		font-size: 18px;
	}
	h2 :global(svg) {
		color: var(--sy-accent);
	}
	blockquote {
		margin: 18px 0 16px;
		max-height: 120px;
		overflow: auto;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
		background: #8b988e15;
		padding: 10px 14px;
		border-left: 3px solid var(--sy-accent);
		border-radius: 3px 8px 8px 3px;
	}
	.note {
		margin-top: 7px;
		font-size: 13px;
		color: var(--sy-muted);
	}
	[role="alert"] {
		margin-top: 9px;
		color: var(--sy-error);
	}
	footer {
		margin-top: 22px;
		display: flex;
		justify-content: flex-end;
		gap: 10px;
	}
	button {
		font-weight: 550;
		padding: 8px 15px;
		min-height: 42px;
		border-radius: 10px;
		font-size: 14px;
	}
	button:hover {
		background: #8080801c;
	}
	.primary {
		background: var(--sy-accent);
		color: var(--sy-canvas);
	}
	.primary:hover {
		filter: brightness(1.12);
	}
	button:disabled {
		opacity: 0.6;
	}
</style>
