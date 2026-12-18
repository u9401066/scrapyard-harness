<!-- Scrapyard browser preferences, Apache-2.0. Reuses HF Chat UI's theme controller. -->
<script lang="ts">
	import Sun from "~icons/lucide/sun";
	import Moon from "~icons/lucide/moon";
	import Monitor from "~icons/lucide/monitor";
	import { setTheme, subscribeToTheme, type ThemePreference } from "#lib/switchTheme";
	import {
		messageSize,
		messageSizes,
		setMessageSize,
		isMessageSizeSaved,
	} from "#lib/stores/messageSize";

	const optionClass =
		"flex min-h-11 items-center justify-center gap-1 rounded-lg text-gray-600 peer-checked:bg-white peer-checked:font-medium peer-checked:text-gray-900 peer-checked:shadow-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-blue-500 max-sm:flex-col max-sm:text-xs dark:text-gray-300 dark:peer-checked:bg-gray-700 dark:peer-checked:text-white";
	const themes = [
		{ value: "system", label: "跟隨系統", icon: Monitor },
		{ value: "light", label: "淺色", icon: Sun },
		{ value: "dark", label: "深色", icon: Moon },
	] as const;
	const sizes = [
		{ value: "compact", label: "小" },
		{ value: "regular", label: "標準" },
		{ value: "large", label: "大" },
	] as const;
	let theme = $state<ThemePreference>("system");
	let themeSaved = $state(true);
	let sizeSaved = $state(isMessageSizeSaved());
	$effect(() =>
		subscribeToTheme(({ preference, saved }) => {
			theme = preference;
			themeSaved = saved;
		})
	);
</script>

<div class="space-y-6 text-sm text-gray-800 dark:text-gray-100">
	<fieldset>
		<legend class="mb-2 font-medium">主題</legend>
		<div class="grid grid-cols-3 gap-1 rounded-xl bg-gray-100 p-1 dark:bg-gray-800">
			{#each themes as option}
				<label class="relative min-w-0 cursor-pointer">
					<input
						class="peer absolute inset-0 size-full cursor-pointer opacity-0"
						type="radio"
						name="sy-theme"
						value={option.value}
						checked={theme === option.value}
						onchange={() => setTheme(option.value)}
					/>
					<span class={optionClass}><option.icon aria-hidden="true" />{option.label}</span>
				</label>
			{/each}
		</div>
	</fieldset>
	<fieldset>
		<legend class="mb-2 font-medium">訊息字級</legend>
		<div class="grid grid-cols-3 gap-1 rounded-xl bg-gray-100 p-1 dark:bg-gray-800">
			{#each sizes as size}
				<label class="relative min-w-0 cursor-pointer">
					<input
						class="peer absolute inset-0 size-full cursor-pointer opacity-0"
						type="radio"
						name="sy-size"
						value={size.value}
						checked={$messageSize === size.value}
						onchange={() => (sizeSaved = setMessageSize(size.value))}
					/>
					<span class={optionClass} style:font-size={messageSizes[size.value]}>{size.label}</span>
				</label>
			{/each}
		</div>
	</fieldset>
	<div class="rounded-xl border border-gray-200 px-4 py-3 dark:border-gray-700">
		<div class="mb-1 text-xs text-gray-500 dark:text-gray-400">訊息預覽</div>
		<p class="leading-relaxed" style:font-size={messageSizes[$messageSize]}>
			先讓程式跑起來，再用測試守住每一次修改。
		</p>
	</div>
	{#if themeSaved && sizeSaved}
		<p class="text-xs text-gray-500 dark:text-gray-400">變更會立即套用，並儲存在這個瀏覽器。</p>
	{:else}
		<p role="alert" class="text-amber-700 dark:text-amber-400">
			瀏覽器無法儲存偏好，變更僅在本頁生效。
		</p>
	{/if}
</div>
