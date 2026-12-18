<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { maxDraftLength as limit, type SessionDraft } from "@scrapyard/protocol";
	import "@scrapyard/client/presentation.css";
	import { onMount, tick, untrack } from "svelte";
	import Refresh from "~icons/lucide/refresh-cw";
	import Close from "~icons/lucide/x";
	import Upload from "~icons/lucide/cloud-upload";
	import Trash from "~icons/lucide/trash-2";

	let {
		sid,
		title,
		draft,
		api,
		onapply,
		onclose,
	}: {
		sid: string;
		title: string;
		draft: string;
		api: <T>(path: string, body?: object) => Promise<T>;
		onapply: (content: string) => void;
		onclose: () => void;
	} = $props();
	const owner = untrack(() => sid);
	const path = "sessions/" + encodeURIComponent(owner) + "/draft";
	type Action = "save" | "clear" | "apply";
	const prompts = {
		save: "要用本機文字覆蓋伺服器草稿嗎？其他配對裝置將讀到新版本。",
		clear: "確定清除伺服器上的文字草稿嗎？本機輸入區會保留原文。",
		apply: "要用伺服器草稿取代輸入區的文字嗎？本機未儲存的文字會被覆蓋。",
	};
	const labels = { save: "確認覆蓋", clear: "確認清除", apply: "確認取代" };
	let dialog: HTMLDialogElement;
	let cancel = $state<HTMLButtonElement>();
	let remote = $state<SessionDraft>();
	let busy = $state<"read" | "write">();
	let confirm = $state<{ action: Action; local: string; version: number }>();
	let error = $state("");
	let notice = $state("");
	const active = $derived(!!owner && sid === owner);
	const blocked = $derived(!active || !!busy || !!error || !remote);
	const saved = $derived(remote?.content ?? "");
	const append = $derived(draft + "\n\n" + saved);
	const different = $derived(saved !== draft);
	const canSave = $derived(
		!blocked && different && draft.trim().length > 0 && draft.length <= limit
	);
	const canApply = $derived(!blocked && different && !!saved);
	const canAppend = $derived(canApply && !!draft && append.length <= limit);

	async function sync(content?: string) {
		if (!active || !dialog?.open || busy || (content !== undefined && blocked)) return;
		const write = content !== undefined;
		const version = remote?.version ?? 0;
		busy = write ? "write" : "read";
		notice = error = "";
		try {
			const result = await api<SessionDraft>(path, write ? { version, content } : undefined);
			if (!dialog?.open || !active) return;
			if (
				result.sessionId !== owner ||
				!Number.isSafeInteger(result.version) ||
				result.version < version ||
				typeof result.content !== "string" ||
				result.content.length > limit ||
				(write && (result.version !== version + 1 || result.content !== content))
			)
				throw Error("Invalid draft");
			remote = result;
			if (write) notice = content ? "已儲存文字草稿。" : "已清除伺服器草稿。";
		} catch (cause) {
			if (!dialog?.open || !active) return;
			const conflict =
				(cause instanceof Error && /Draft changed|\b409\b/i.test(cause.message)) ||
				(typeof cause === "object" && cause !== null && "status" in cause && cause.status === 409);
			error = conflict
				? "另一台裝置已更新草稿。請重新整理後再確認。"
				: write
					? "無法確認儲存結果，請重新整理後再試。"
					: "無法讀取伺服器草稿，請重新整理。";
		} finally {
			busy = undefined;
		}
	}
	function apply(content: string) {
		if (blocked || !dialog.open || !content || content.length > limit) return;
		onapply(content);
		dialog.close();
	}
	async function choose(action: Action) {
		if (blocked || !remote || (action === "save" && !canSave) || (action === "apply" && !canApply))
			return;
		if (action === "save" && !saved) return sync(draft);
		if (action === "apply" && !draft) return apply(saved);
		notice = "";
		confirm = { action, local: draft, version: remote.version };
		await tick();
		cancel?.focus({ preventScroll: true });
	}
	function proceed() {
		const request = confirm;
		confirm = undefined;
		if (!request || blocked) return;
		if (request.version !== remote?.version || request.local !== draft) {
			notice = "草稿內容已變更，請重新確認。";
			return;
		}
		if (request.action === "apply") apply(saved);
		else void sync(request.action === "clear" ? "" : draft);
	}
	onMount(() => {
		dialog.showModal();
		void sync();
	});
</script>

<dialog
	bind:this={dialog}
	data-sy-shell
	aria-labelledby="shared-draft-heading"
	{onclose}
	oncancel={(e) => {
		if (busy === "write" || confirm) e.preventDefault();
		confirm = undefined;
	}}
>
	<header class="flex items-center gap-2">
		<div class="min-w-0 grow">
			<h2 id="shared-draft-heading" class="text-lg font-semibold">跨裝置草稿</h2>
			{#if active}<p class="truncate text-xs">{title}</p>{/if}
		</div>
		<button
			type="button"
			class="icon"
			aria-label="關閉跨裝置草稿"
			disabled={busy === "write"}
			onclick={() => dialog.close()}><Close /></button
		>
	</header>
	{#if !active}
		<p role="alert">對話已切換，請重新開啟草稿。</p>
	{:else}
		<p class="hint">同一台 Harness 伺服器的配對裝置都能讀取已儲存的文字。附件只留在本頁。</p>
		<section>
			<div class="row">
				<h3>本機輸入區</h3>
				<span>{draft.length.toLocaleString("en-US")} / 16,000 字元</span>
			</div>
			{#if different && draft}<pre aria-label="本機文字預覽">{draft}</pre>{/if}
			{#if draft.length > limit}<p role="alert">請將文字縮短至 16,000 個字元以內再儲存。</p>{/if}
		</section>
		<section>
			<div class="row">
				<h3>伺服器草稿</h3>
				{#if remote}<span>版本 {remote.version} · {saved.length.toLocaleString("en-US")} 字元</span
					>{/if}
				<button
					type="button"
					class="icon"
					aria-label="重新整理"
					title="重新整理"
					disabled={!!busy || !!confirm}
					onclick={() => sync()}><Refresh /></button
				>
			</div>
			{#if saved}<pre aria-label="伺服器草稿預覽">{saved}</pre>
			{:else if remote}<p class="empty">尚無已儲存的文字。</p>{/if}
			{#if busy}<p role="status">{busy === "read" ? "正在讀取草稿…" : "正在儲存草稿…"}</p>
			{:else if error}<p role="alert">{error}</p>
			{:else if notice}<p role="status">{notice}</p>
			{:else if saved && !different}<p role="status">兩邊內容相同。</p>
			{:else if draft && saved && append.length > limit}<p role="status">
					附加後超過 16,000 個字元，請先縮短本機文字。
				</p>{/if}
		</section>
		{#if confirm}
			<footer>
				<p role="alert">{prompts[confirm.action]}</p>
				<div class="flex justify-end gap-2">
					<button type="button" bind:this={cancel} onclick={() => (confirm = undefined)}
						>取消</button
					>
					<button
						type="button"
						class="primary"
						class:danger={confirm.action === "clear"}
						onclick={proceed}>{labels[confirm.action]}</button
					>
				</div>
			</footer>
		{:else}
			<footer class="actions">
				<button type="button" class="primary" disabled={!canSave} onclick={() => choose("save")}
					><Upload />儲存文字草稿</button
				>
				<button type="button" disabled={!canApply} onclick={() => choose("apply")}
					>套用至輸入區</button
				>
				<button
					type="button"
					class="danger"
					disabled={blocked || !saved}
					onclick={() => choose("clear")}><Trash />清除已存草稿</button
				>
				<button type="button" disabled={!canAppend} onclick={() => apply(append)}
					>附加至輸入區</button
				>
			</footer>
		{/if}
	{/if}
</dialog>

<style>
	dialog {
		--line: color-mix(in srgb, var(--sy-border) 60%, transparent);
		margin: auto;
		width: min(480px, 94vw);
		max-width: 100vw;
		max-height: 92dvh;
		padding: clamp(16px, 4vw, 24px);
		color: var(--sy-text, #152a25);
		background: var(--sy-canvas, #fff);
		border: 1px solid var(--line);
		border-radius: 18px;
		box-shadow: 0 20px 80px #0003;
		font-size: 14px;
		line-height: 1.55;
		overflow: auto;
	}
	dialog::backdrop {
		background: #090e13a1;
		backdrop-filter: blur(3px);
	}
	.hint {
		margin: 14px 0;
		font-size: 13px;
	}
	p,
	span {
		color: var(--sy-muted, #526660);
	}
	section {
		border-top: 1px solid var(--line);
		padding: 8px 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
	}
	h3 {
		margin-right: auto;
		font-weight: 600;
	}
	span {
		font-size: 12px;
	}
	pre,
	.empty {
		margin-top: 6px;
		padding: 12px 14px;
		max-height: min(18dvh, 160px);
		overflow: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		background: color-mix(in srgb, var(--sy-accent) 6%, transparent);
		border-radius: 10px;
		font: inherit;
	}
	pre {
		user-select: text;
	}
	footer {
		margin-top: 12px;
	}
	.actions {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-height: 42px;
		padding: 6px 8px;
		border: 1px solid var(--line);
		border-radius: 10px;
		font-weight: 500;
		cursor: pointer;
	}
	button.icon {
		min-height: 36px;
		width: 36px;
		border: none;
	}
	button:not(:disabled):hover {
		background: color-mix(in srgb, var(--sy-accent) 8%, transparent);
	}
	button:disabled {
		cursor: default;
		opacity: 0.48;
	}
	button.primary {
		background: var(--sy-accent, #215f51);
		color: var(--sy-canvas, #fff);
	}
	button.primary:not(:disabled):hover {
		background: color-mix(in srgb, var(--sy-accent) 88%, var(--sy-text));
	}
	button.danger,
	[role="alert"] {
		color: var(--sy-error, #a83532);
	}
	button.primary.danger {
		background: var(--sy-error);
		color: var(--sy-canvas);
	}
	[role="alert"],
	[role="status"] {
		padding: 8px 0;
		font-size: 13px;
	}
	dialog :global(svg) {
		width: 16px;
		height: 16px;
		flex: none;
	}
</style>
