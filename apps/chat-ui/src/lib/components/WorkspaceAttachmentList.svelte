<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { tick } from "svelte";
	import FileText from "~icons/lucide/file-text";
	import Close from "~icons/lucide/x";
	import type { ChatAttachment } from "#lib/types/ChatAttachment";
	let {
		files,
		disabled,
		onchange,
		pending = false,
		error = "",
	}: {
		files: ChatAttachment[];
		disabled: boolean;
		onchange: (files: ChatAttachment[]) => void;
		pending?: boolean;
		error?: string;
	} = $props();
	let dialog: HTMLDialogElement;
	let selected = $state.raw<ChatAttachment>();
	const preview = $derived(selected && files.includes(selected) ? selected : undefined);
	const image = (file: ChatAttachment) => `data:${file.type};base64,${file.data}`;
	async function show(file: ChatAttachment) {
		selected = file;
		await tick();
		if (preview && dialog?.isConnected) dialog.showModal();
	}
	$effect(() => {
		if (!preview && dialog?.open) dialog.close();
	});
</script>

{#if files.length || pending || error}
	<div class="min-w-0 px-2.5 pt-2.5 text-xs text-gray-700 dark:text-gray-200">
		{#if files.length}
			<ul class="scrollbar-custom flex gap-2 overflow-x-auto" aria-label="訊息附件">
				{#each files as file, index}
					<li
						class="flex max-w-[min(15rem,80%)] shrink-0 items-center rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900"
					>
						<button
							type="button"
							class="flex min-w-0 items-center gap-2 rounded-lg py-1.5 pl-2 text-left hover:underline focus-visible:outline-offset-[-2px]"
							aria-label={"預覽 " + file.name}
							title={file.name}
							onclick={() => show(file)}
						>
							{#if file.type === "text/plain"}
								<FileText
									aria-hidden="true"
									class="mx-1.5 size-4 shrink-0 text-gray-500 dark:text-gray-400"
								/>
							{:else}
								<img class="size-7 shrink-0 rounded-md object-cover" alt="" src={image(file)} />
							{/if}
							<span class="truncate">{file.name}</span>
						</button>
						<button
							type="button"
							disabled={disabled || pending}
							aria-label={"移除 " + file.name}
							title="移除附件"
							class="grid size-10 shrink-0 place-items-center rounded-lg text-gray-500 hover:text-gray-900 disabled:opacity-45 sm:size-8 dark:text-gray-400 dark:hover:text-white"
							onclick={() => onchange(files.filter((_, i) => i !== index))}
						>
							<Close class="size-4" aria-hidden="true" />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
		{#if pending}<p role="status" class="mx-1 mt-1">正在讀取附件…</p>{/if}
		{#if error}<p role="alert" class="mx-1 mt-1 text-red-600 dark:text-red-400">{error}</p>{/if}
	</div>
{/if}
<dialog
	bind:this={dialog}
	aria-label={preview ? "預覽 " + preview.name : "附件預覽"}
	class="m-auto w-[min(92vw,40rem)] rounded-2xl bg-white text-gray-800 shadow-xl backdrop:bg-black/45 dark:bg-gray-900 dark:text-gray-100"
	onclose={() => (selected = undefined)}
>
	{#if preview}
		<header class="flex items-center gap-3 border-b px-4 py-2 dark:border-gray-700">
			<h2 class="min-w-0 grow text-sm font-semibold break-all">{preview.name}</h2>
			<button
				type="button"
				aria-label="關閉附件預覽"
				onclick={() => dialog.close()}
				class="grid size-10 shrink-0 place-items-center rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
			>
				<Close aria-hidden="true" />
			</button>
		</header>
		{#if preview.type === "text/plain"}
			<pre
				class="max-h-[65dvh] overflow-auto p-4 text-sm wrap-anywhere whitespace-pre-wrap">{preview.data}</pre>
		{:else}
			<img
				class="mx-auto max-h-[65dvh] max-w-full object-contain p-3"
				src={image(preview)}
				alt={preview.name}
			/>
		{/if}
	{/if}
</dialog>
