<!-- Scrapyard side chat for the HF Chat UI workspace, Apache-2.0. -->
<script lang="ts">
	import type { SideChat, SideChatRequest, SideChatSummary } from "@scrapyard/protocol";
	import { onMount, tick, untrack } from "svelte";
	import Close from "~icons/lucide/x";
	import Plus from "~icons/lucide/plus";
	import Refresh from "~icons/lucide/refresh-cw";
	import Messages from "~icons/lucide/messages-square";
	import Insert from "~icons/lucide/corner-down-left";
	import Arrow from "~icons/lucide/arrow-up";
	import MarkdownRenderer from "./chat/MarkdownRenderer.svelte";
	import { messageSize, messageSizes } from "#lib/stores/messageSize";

	let {
		sid,
		sourceSeq,
		initial,
		api,
		onclose,
		oninsert,
	}: {
		sid: string;
		sourceSeq: number | undefined;
		initial: string;
		api: <T>(path: string, body?: object) => Promise<T>;
		onclose: () => void;
		oninsert: (text: string) => void;
	} = $props();
	type Request = Omit<SideChatRequest, "sessionId">;
	const parent = untrack(() => sid);
	const path = "sessions/" + encodeURIComponent(parent) + "/side-chats";
	let dialog: HTMLDialogElement;
	let input: HTMLTextAreaElement;
	let transcript: HTMLDivElement;
	let history = $state<SideChatSummary[]>([]);
	let thread = $state<SideChat>();
	let draft = $state(untrack(() => initial.trim()));
	let sending = $state(false),
		loading = $state(false),
		historyError = $state(false);
	let error = $state("");
	let failed = $state<Request>();
	const drafts = new Map<string, { draft: string; failed?: Request }>();
	const anchor = $derived(thread?.sourceSeq ?? sourceSeq);
	const sameRetry = $derived(failed && failed.content === draft.trim() ? failed : undefined);
	const valid = $derived(
		!!parent && parent === sid && !!anchor && !!draft.trim() && draft.trim().length <= 16000
	);
	const busy = $derived(sending || loading);
	const active = () => dialog?.open && parent === sid;
	function remember(t: SideChat) {
		const entry = { sessionId: parent, sideId: t.sideId, title: t.turns[0].question.slice(0, 80) };
		history = [entry, ...history.filter((h) => h.sideId !== t.sideId)];
	}
	async function bottom() {
		await tick();
		if (!active()) return;
		transcript.scrollTop = transcript.scrollHeight;
		input.focus({ preventScroll: true });
	}
	async function list() {
		if (!parent) return;
		try {
			const rows = await api<SideChatSummary[]>(path);
			if (!active()) return;
			history = rows.filter((h) => h.sessionId === parent);
			if (thread) remember(thread);
			historyError = false;
		} catch {
			if (active()) historyError = true;
		}
	}
	async function choose(id: string) {
		if (busy || !active()) return;
		loading = true;
		error = "";
		try {
			const next = id ? await api<SideChat>(path + "/" + encodeURIComponent(id)) : undefined;
			if (!active()) return;
			if (id && (!next || next.sessionId !== parent || next.sideId !== id || !next.turns.length))
				throw Error("Wrong thread");
			drafts.set(thread?.sideId ?? "", { draft, failed });
			thread = next;
			const saved = drafts.get(id);
			draft = saved?.draft ?? "";
			failed = saved?.failed;
			if (failed && next?.turns.some((t) => t.messageId === failed?.messageId)) {
				if (failed.content === draft.trim()) draft = "";
				failed = undefined;
			}
			if (failed) error = "尚未確認側問結果，可重試或編輯原問題。";
		} catch {
			if (active()) error = "無法開啟這串側問，請重新整理紀錄。";
		} finally {
			loading = false;
		}
		await bottom();
	}
	async function ask() {
		if (!active() || !valid || busy || !anchor) return;
		const request: Request = sameRetry ?? {
			sideId: thread?.sideId ?? crypto.randomUUID(),
			sourceSeq: anchor,
			excerpt: thread?.excerpt ?? "",
			messageId: crypto.randomUUID(),
			content: draft.trim(),
			previousTurns: thread?.turns.length ?? 0,
		};
		sending = true;
		error = "";
		try {
			const result = await api<SideChat>(path, request);
			if (!active()) return;
			const receipt = result.turns[request.previousTurns];
			if (
				result.sessionId !== parent ||
				result.sideId !== request.sideId ||
				result.sourceSeq !== request.sourceSeq ||
				result.excerpt !== request.excerpt ||
				receipt?.messageId !== request.messageId ||
				receipt.question !== request.content ||
				!receipt.answer.trim()
			)
				throw Error("Wrong side chat receipt");
			thread = result;
			remember(result);
			failed = undefined;
			draft = "";
			drafts.delete(request.previousTurns ? request.sideId : "");
		} catch {
			if (!active()) return;
			failed = request;
			error = "未收到側問回覆。可重試原問題，或重新整理查看最新紀錄。";
		} finally {
			sending = false;
		}
		await bottom();
	}
	onMount(() => {
		dialog.showModal();
		void list();
		if (initial.trim()) void ask();
		else if (anchor) input.focus();
	});
</script>

<dialog
	bind:this={dialog}
	class="panel bg-white text-sm text-gray-800 dark:bg-gray-900 dark:text-gray-100"
	aria-labelledby="side-chat-title"
	{onclose}
>
	<header class="flex items-center gap-2 border-b px-4 py-3 dark:border-gray-700">
		<Messages aria-hidden="true" class="size-5" />
		<h2 class="text-base font-semibold" id="side-chat-title">側邊對話</h2>
		<span
			class="rounded-md bg-gray-100 px-2 py-0.5 text-xs text-gray-500 dark:bg-gray-800 dark:text-gray-300"
			>唯讀</span
		>
		<button
			class="ml-auto"
			type="button"
			aria-label="新增側問"
			title="新增側問"
			disabled={busy || !thread}
			onclick={() => choose("")}><Plus /></button
		>
		<button type="button" aria-label="關閉側邊對話" onclick={() => dialog.close()}><Close /></button
		>
	</header>
	<div class="border-b px-4 py-3 dark:border-gray-700">
		<div class="flex items-center gap-2">
			<select
				class="min-w-0 flex-1 rounded-lg border bg-transparent px-2 py-2 dark:border-gray-700 dark:bg-gray-800"
				aria-label="側問紀錄"
				value={thread?.sideId ?? ""}
				disabled={busy}
				onchange={(e) => {
					const id = e.currentTarget.value;
					e.currentTarget.value = thread?.sideId ?? "";
					void choose(id);
				}}
			>
				<option value="">新增側問</option>
				{#each history as h (h.sideId)}
					<option value={h.sideId}>{h.title}</option>
				{/each}
			</select>
			<button
				type="button"
				aria-label="重新整理側問紀錄"
				title="重新整理側問紀錄"
				disabled={busy}
				onclick={() => {
					void list();
					if (thread) void choose(thread.sideId);
				}}><Refresh /></button
			>
		</div>
		{#if historyError}<p role="alert" class="mt-2 text-red-600 dark:text-red-400">
				無法載入側問紀錄，請重新整理。
			</p>{/if}
		<p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
			{anchor
				? "參考主對話至 #" + anchor + "，不執行工具，也不會中斷主工作。"
				: "先在主對話傳送訊息，或開啟已有的側問。"}
		</p>
		{#if thread?.excerpt}
			<details class="mt-2 text-xs">
				<summary class="cursor-pointer">引用的段落</summary>
				<p class="max-h-20 overflow-auto whitespace-pre-wrap">{thread.excerpt}</p>
			</details>
		{/if}
	</div>
	<div
		class="scrollbar-custom min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5"
		bind:this={transcript}
		aria-label="側問內容"
		role="region"
	>
		{#each thread?.turns ?? [] as turn (turn.messageId)}
			<section>
				<p
					class="mb-4 ml-auto w-fit max-w-[90%] rounded-2xl bg-gray-100 px-4 py-2 whitespace-pre-wrap dark:bg-gray-800"
					style:font-size={messageSizes[$messageSize]}
				>
					{turn.question}
				</p>
				<div
					class="prose max-w-none text-sm dark:prose-invert"
					style:font-size={messageSizes[$messageSize]}
				>
					<MarkdownRenderer content={turn.answer} />
				</div>
				<button
					type="button"
					class="mt-2 text-xs text-gray-600 dark:text-gray-300"
					disabled={busy || sid !== parent}
					onclick={() => {
						if (!active()) return;
						oninsert(turn.answer);
						dialog.close();
					}}><Insert />插入主草稿</button
				>
			</section>
		{:else}
			{#if !busy}<div class="grid min-h-40 place-content-center gap-2 text-center">
					<h3 class="text-base font-medium">想釐清哪個細節？</h3>
					<p class="text-gray-500 dark:text-gray-400">回答保留在這裡，可選擇插入主對話草稿。</p>
				</div>{/if}
		{/each}
		{#if busy}<p role="status" class="text-gray-500 dark:text-gray-400">
				{sending ? "正在回覆側問…" : "正在載入對話…"}
			</p>{/if}
	</div>
	<form
		class="border-t p-4 dark:border-gray-700"
		onsubmit={(e) => {
			e.preventDefault();
			void ask();
		}}
	>
		{#if error}<p role="alert" class="mb-2 text-red-600 dark:text-red-400">{error}</p>{/if}
		{#if draft.trim().length > 16000}<p role="alert" class="mb-2 text-red-600 dark:text-red-400">
				側問最多 16,000 個字元。
			</p>{/if}
		<div
			class="composer flex items-end gap-2 rounded-2xl border p-2 focus-within:border-gray-400 dark:border-gray-700"
		>
			<textarea
				bind:this={input}
				bind:value={draft}
				disabled={!anchor || busy || sid !== parent}
				aria-label="側問訊息"
				placeholder={thread ? "繼續追問…" : "輸入側問…"}
				rows="2"
				class="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-base focus:outline-none"
				onkeydown={(e) => {
					if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
						e.preventDefault();
						void ask();
					}
				}}
			></textarea>
			<button
				type="submit"
				disabled={!valid || busy}
				aria-label={sameRetry ? "重試側問" : "送出側問"}
				>{#if sameRetry}重試{:else}<Arrow />{/if}</button
			>
		</div>
	</form>
</dialog>

<style>
	.panel {
		margin: auto 0 auto auto;
		width: min(100vw, 32rem);
		height: 100dvh;
		max-width: 100vw;
		max-height: 100dvh;
		padding: env(safe-area-inset-top) 0 env(safe-area-inset-bottom);
		overflow: hidden;
		overflow-wrap: anywhere;
	}
	.panel[open] {
		display: flex;
		flex-direction: column;
	}
	.panel::backdrop {
		background: rgb(0 0 0 / 35%);
	}
	header,
	.panel > div:first-of-type,
	form {
		flex-shrink: 0;
	}
	button {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		min-width: 38px;
		min-height: 38px;
		border-radius: 10px;
		padding: 4px 8px;
	}
	button[type="button"]:hover:enabled {
		background: rgb(128 128 128 / 14%);
	}
	button:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.composer button {
		color: var(--color-white);
		background: var(--color-gray-900);
		border-radius: 999px;
	}
	.composer button:hover:enabled {
		opacity: 0.85;
	}
	:global(.dark) .composer button {
		color: var(--color-gray-900);
		background: white;
	}
	@media (max-width: 640px) {
		select {
			font-size: 16px;
		}
		button {
			min-width: 42px;
			min-height: 42px;
		}
	}
</style>
