<!-- SPDX-License-Identifier: Apache-2.0 -->
<script lang="ts">
	import { onDestroy } from "svelte";
	import Paperclip from "~icons/lucide/paperclip";
	import type { ChatAttachment } from "#lib/types/ChatAttachment";
	import {
		AttachmentRejection,
		imageAccept,
		readChatAttachments,
		textAccept,
	} from "#lib/utils/readChatAttachments";

	let {
		files,
		images,
		disabled,
		onchange,
		onstatus,
	}: {
		files: ChatAttachment[];
		images: boolean;
		disabled: boolean;
		onchange: (files: ChatAttachment[]) => void;
		onstatus?: (pending: boolean, error: string) => void;
	} = $props();
	let input: HTMLInputElement;
	let pending = $state(false);
	let mounted = true;
	onDestroy(() => {
		mounted = false;
	});

	export async function add(selected: File[]) {
		if (!mounted || disabled || !selected.length) return;
		if (pending) {
			onstatus?.(true, "正在讀取其他附件，請稍後再加入。");
			return;
		}
		const previous = files;
		pending = true;
		onstatus?.(true, "");
		let next: ChatAttachment[];
		try {
			next = await readChatAttachments(previous, selected, images);
		} catch (error) {
			if (!mounted) return;
			pending = false;
			onstatus?.(
				false,
				error instanceof AttachmentRejection ? error.message : "無法讀取附件，請重新選擇檔案。"
			);
			return;
		}
		if (!mounted) return;
		pending = false;
		if (previous !== files || disabled || (!images && next.some((f) => f.type !== "text/plain"))) {
			onstatus?.(false, "對話或模型已變更，請重新選擇附件。");
			return;
		}
		onchange(next);
		onstatus?.(false, "");
	}
</script>

<input
	bind:this={input}
	class="hidden"
	type="file"
	multiple
	aria-label="選擇附件"
	disabled={disabled || pending}
	accept={images ? textAccept + "," + imageAccept : textAccept}
	onchange={(event) => {
		const selected = Array.from(event.currentTarget.files ?? []);
		event.currentTarget.value = "";
		void add(selected);
	}}
/>
<button
	type="button"
	aria-label="加入附件"
	aria-busy={pending}
	title={images ? "加入文字或圖片附件（最多 4 個）" : "加入文字附件（此對話未開放圖片）"}
	class="grid size-9 shrink-0 place-items-center rounded-full text-gray-600 hover:bg-gray-200 disabled:opacity-45 sm:size-8 dark:text-gray-300 dark:hover:bg-gray-700"
	disabled={disabled || pending}
	onclick={() => input.click()}
>
	<Paperclip class="size-4" aria-hidden="true" />
</button>
