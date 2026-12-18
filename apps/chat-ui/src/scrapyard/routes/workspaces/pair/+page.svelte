<script lang="ts">
	import Logo from "#lib/components/icons/Logo.svelte";
	import ScrapyardLinks from "#lib/components/ScrapyardLinks.svelte";
	import { enhance } from "$app/forms";
	import { onMount } from "svelte";
	import type { SubmitFunction } from "$app/forms";
	import type { PageProps } from "./$types";
	let { data, form }: PageProps = $props();
	let checker = $state<HTMLFormElement>();
	let busy = $state(false);
	let tokenEntry = $state(false);
	const submit: SubmitFunction = ({ cancel }) => {
		if (busy) {
			cancel();
			return;
		}
		busy = true;
		return async ({ update }) => {
			try {
				await update({ reset: false, invalidateAll: false });
			} finally {
				busy = false;
			}
		};
	};
	onMount(() => {
		const check = () => {
			if (
				!document.hidden &&
				!busy &&
				form?.state !== "expired" &&
				!(
					tokenEntry &&
					(document.activeElement instanceof HTMLInputElement || form?.state === "invalidToken")
				)
			)
				checker?.requestSubmit();
		};
		const timer = setInterval(check, 2000);
		document.addEventListener("visibilitychange", check);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", check);
		};
	});
</script>

<svelte:head><title>連線至工作區 · Scrapyard</title></svelte:head>
<main class="grid min-h-dvh place-items-center bg-gray-50 p-5 dark:bg-gray-900">
	<section
		class="grid w-full max-w-md gap-5 rounded-2xl border border-gray-200 bg-white p-6 shadow-xs sm:p-8 dark:border-gray-700 dark:bg-gray-800"
	>
		<div class="flex items-center gap-1 text-base font-semibold">
			<Logo classNames="size-7 dark:invert" />Scrapyard
		</div>
		<h1 class="text-2xl font-semibold">連線至工作區</h1>
		<ScrapyardLinks />
		{#if form?.state === "expired"}
			<p role="status">配對碼已過期。</p>
			<form method="post">
				<button name="restart" value="1" class="rounded-lg border px-4 py-2">取得新代碼</button>
			</form>
		{:else}
			<div class="grid gap-1 border-t border-gray-200 pt-4 dark:border-gray-700">
				<h2 class="font-semibold">核准這個瀏覽器</h2>
				<p class="text-sm">請在已連線的編輯器核對下方代碼，或請管理員協助配對。</p>
			</div>
			<strong
				class="rounded-xl bg-gray-100 px-4 py-3 text-center font-mono text-2xl tracking-widest select-all dark:bg-gray-900"
				>{data.code}</strong
			>
			<div class="flex flex-wrap gap-2">
				<a
					class="rounded-lg bg-gray-900 px-4 py-2 text-white dark:bg-gray-100 dark:text-gray-900"
					href={"vscode://scrapyard.scrapyard-vscode-client/approve-browser?code=" + data.code}
					>在 VS Code 核准</a
				>
				<a
					class="rounded-lg border px-4 py-2"
					href={"vscode-insiders://scrapyard.scrapyard-vscode-client/approve-browser?code=" +
						data.code}>使用 Insiders</a
				>
			</div>
			<p role="status" class="text-sm">等待核准中。核准後會自動開啟對話，並記住這個瀏覽器。</p>
			<form method="post" bind:this={checker} use:enhance={submit}>
				<noscript><button class="rounded-lg border px-4 py-2">已核准，進入工作區</button></noscript>
			</form>
		{/if}
		<details bind:open={tokenEntry} class="border-t pt-3 text-sm">
			<summary class="cursor-pointer">其他連線方式</summary>
			<p class="my-3">
				若編輯器在另一台電腦，請執行 <b>Scrapyard: Approve Web Browser</b> 並輸入此代碼。
			</p>
			<form method="post" use:enhance={submit} class="grid gap-2">
				<label
					>已有 Harness 存取權杖<input
						type="password"
						name="token"
						autocomplete="current-password"
						required
						class="mt-1 block w-full rounded-md border px-2 py-1"
					/></label
				>
				<button class="justify-self-start rounded-md border px-3 py-1" disabled={busy}
					>使用權杖登入</button
				>
			</form>
			{#if form?.state === "invalidToken"}<p role="alert">
					權杖無效。請核對權杖，或使用上方的配對碼。
				</p>{/if}
		</details>
	</section>
</main>
