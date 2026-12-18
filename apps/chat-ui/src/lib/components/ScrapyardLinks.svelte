<!-- Apache-2.0. Installation remains available before pairing. -->
<script lang="ts">
	import { page } from "$app/state";
	import Github from "~icons/bi/github";
	import Info from "~icons/lucide/circle-help";
	import Download from "~icons/lucide/download";
	import Copy from "~icons/lucide/copy";
	import Arrow from "~icons/lucide/arrow-up-right";
	let { compact = false }: { compact?: boolean } = $props();
	const helpId = $props.id();
	const repository = "https://github.com/u9401066/scrapyard-harness";
	const version = import.meta.env.VITE_SCRAPYARD_EXTENSION;
	const release = repository + "/releases/download/v" + import.meta.env.VITE_SCRAPYARD_RELEASE;
	const name = "scrapyard-vscode-client-" + version + ".vsix";
	const local = import.meta.env.VITE_SCRAPYARD_BUNDLED === "yes";
	const download = (local ? "/downloads" : release) + "/" + name;
	let endpoint = $derived(page.data?.publicIdeUrl);
	const certificate = import.meta.env.VITE_SCRAPYARD_PUBLIC_CERT === "yes";
	let connect = $derived(
		endpoint
			? "://scrapyard.scrapyard-vscode-client/connect?server=" + encodeURIComponent(endpoint)
			: ""
	);
	let notice = $state("");
	async function copy() {
		if (!endpoint) return;
		try {
			await navigator.clipboard.writeText(endpoint);
			notice = "已複製網址";
		} catch {
			notice = "請選取上方網址手動複製";
		}
	}
</script>

<div class="install" class:compact>
	{#if !compact}
		<h2 class="text-base font-semibold">第一次使用 VS Code？</h2>
		<p>
			下載安裝包，在 VS Code 命令選擇區執行 <b>Extensions: Install from VSIX…</b>，選取下載的檔案。
		</p>
	{/if}
	<div class="links">
		<a
			class="download"
			aria-label={"下載 VS Code 擴充套件 " + version}
			href={download}
			download={name}
			rel="noopener noreferrer"
			title={"下載 " + name}
			><Download /><span>{compact ? "VS Code" : "下載 VS Code 擴充套件"}</span>{#if !compact}<small
					>v{version}</small
				>{/if}</a
		>
		<a
			title="GitHub"
			href={repository}
			target="_blank"
			rel="noopener noreferrer"
			aria-label="GitHub"><Github />GitHub<Arrow /></a
		>
	</div>
	{#if connect && !compact}
		<div class="jump">
			<span>安裝後</span><a href={"vscode" + connect}>用 VS Code 連線</a><a
				href={"vscode-insiders" + connect}>用 Insiders 連線</a
			>
		</div>
	{/if}
	{#snippet help()}
		<p class="versions">
			此版搭配 · Web {import.meta.env.VITE_SCRAPYARD_WEB} · Harness {import.meta.env
				.VITE_SCRAPYARD_RELEASE} · Client {import.meta.env.VITE_SCRAPYARD_CLIENT} · VSIX {version}
		</p>
		{#if compact}<p>
				在 VS Code 執行 <b>Extensions: Install from VSIX…</b>，選擇下載的安裝包。
			</p>{/if}
		<p>
			執行 <b>Scrapyard: Connect to Harness</b>，輸入{endpoint
				? "以下網址"
				: "管理者提供的網址"}。需要權杖時，向管理員取得並在編輯器輸入。配對碼不能當作權杖。
		</p>
		{#if endpoint}
			<div class="endpoint">
				<code>{endpoint}</code><button type="button" aria-label="複製連線網址" onclick={copy}
					><Copy /></button
				>
			</div>
			{#if notice}<p role="status">{notice}</p>{/if}
		{/if}
		{#if endpoint?.startsWith("wss:") && certificate}
			<p class="cert">
				若編輯器提示自簽憑證，請<a
					href="/downloads/scrapyard-https.crt"
					download="scrapyard-https.crt">下載公開憑證</a
				>，選取檔案並向管理員核對指紋。
			</p>
		{/if}
	{/snippet}
	{#if compact}
		<button class="help" popovertarget={helpId} aria-label="安裝與連線" title="安裝與連線"
			><Info /></button
		>
		<div
			popover="auto"
			id={helpId}
			class="install-help"
			data-sy-shell
			ontoggle={() => (notice = "")}
		>
			<strong>安裝與連線</strong>{@render help()}
			<button popovertarget={helpId} popovertargetaction="hide">關閉</button>
		</div>
	{:else}
		<details ontoggle={() => (notice = "")}><summary>安裝與連線</summary>{@render help()}</details>
	{/if}
</div>

<style>
	.versions {
		font-size: 0.8rem;
		line-height: 1.6;
		overflow-wrap: anywhere;
	}
	.install.compact {
		display: flex;
		align-items: center;
		gap: 1px;
		overflow: visible;
	}
	.compact .links {
		flex-wrap: nowrap;
	}
	.compact .links a {
		font-size: 0;
		gap: 0 !important;
		color: inherit;
		background: none;
		min-width: 35px;
		min-height: 38px;
		justify-content: center;
	}
	.compact .links :global(svg) {
		width: 18px;
		height: 18px;
	}
	.compact .links :global(svg:nth-of-type(2)) {
		display: none;
	}
	.compact .links a:hover,
	.compact button:hover {
		background: #80808020;
	}
	.install-help {
		margin: auto;
		padding: 24px;
		max-height: 88dvh;
		width: min(420px, 90vw);
		font-size: 14px;
		line-height: 1.6;
		border-radius: 16px;
		background: var(--sy-canvas);
		color: var(--sy-text);
		overflow-wrap: anywhere;
	}
	.install-help::backdrop {
		background: #081b1b60;
	}
	.install-help strong {
		font-size: 18px;
	}
	.install-help button:last-child {
		margin-left: auto;
	}
	.help {
		min-width: 36px;
	}

	.install {
		font-size: 14px;
		min-width: 0;
		border-top: 1px solid #80808035;
		padding-top: 14px;
	}
	.jump {
		display: flex;
		gap: 6px 12px;
		flex-wrap: wrap;
		align-items: center;
		margin-top: 12px;
		font-size: 13px;
	}
	.jump a,
	.cert a {
		text-decoration: underline;
		text-underline-offset: 3px;
		font-weight: 550;
	}
	.cert {
		line-height: 1.55;
		font-size: 13px;
		margin-bottom: 0;
	}
	.links,
	.endpoint,
	.links a,
	button {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
	}
	.links {
		justify-content: space-between;
		flex-wrap: wrap;
	}
	.links a,
	button {
		border-radius: 9px;
		min-height: 40px;
		padding: 8px 10px;
		font-weight: 550;
	}
	.links a:hover,
	button:hover {
		background: #9090901c;
	}
	.links .download {
		background: #17755d16;
		color: #14604d;
	}
	:global(.dark) .links .download {
		background: #71d2b31a;
		color: #9de4cc;
	}
	.links .download:hover {
		background: #4aab8e30;
	}
	.install :global(svg) {
		width: 16px;
		height: 16px;
		flex: none;
	}
	small {
		font-weight: 400;
	}
	details {
		font-size: 13px;
		line-height: 1.55;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		padding: 9px 0 2px;
		opacity: 0.8;
	}
	summary:hover {
		opacity: 1;
	}
	p {
		margin-block: 8px;
	}
	.endpoint {
		padding-left: 9px;
		background: #80808012;
		border-radius: 8px;
		justify-content: space-between;
	}
	code {
		font-size: 12px;
		user-select: all;
	}
	.compact {
		font-size: 13px;
		padding-top: 0;
		border: 0;
		border-bottom: 1px solid #80808035;
		padding-bottom: 8px;
		margin-bottom: 4px;
		max-height: 42dvh;
		overflow: auto;
		touch-action: pan-y;
	}
	.compact summary {
		padding-left: 6px;
	}
	.compact .links a {
		padding: 6px 8px;
		gap: 5px;
	}
	@media (max-width: 430px) {
		.links a {
			padding-inline: 7px;
			font-size: 13px;
			gap: 5px;
		}
		.links small {
			display: none;
		}
	}
</style>
