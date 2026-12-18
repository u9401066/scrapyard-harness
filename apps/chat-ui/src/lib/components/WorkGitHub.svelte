<!-- Scrapyard GitHub App, Apache-2.0. -->
<script lang="ts">
	import { onDestroy } from "svelte";
	import {
		githubWorkResponse,
		githubWorkUrl,
		type WorkItem,
		type GitHubWorkResponse,
		type GitHubWorkRequest,
	} from "@scrapyard/protocol";
	import GitPullRequest from "~icons/lucide/git-pull-request";
	let {
		api,
		item,
		reload,
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		item: WorkItem;
		reload: () => Promise<void>;
	} = $props();
	let connection = $state<GitHubWorkResponse>(),
		busy = $state(false),
		error = $state(""),
		url = $state(""),
		open = $state(false),
		remove = $state("");
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	onDestroy(() => {
		stopped = true;
		clearTimeout(timer);
	});
	async function call(input: GitHubWorkRequest) {
		if (busy) return;
		clearTimeout(timer);
		busy = true;
		error = "";
		try {
			const result = githubWorkResponse.parse(await api("workspace/projects/github", input));
			if (stopped) return;
			connection = result;
			if (result.status === "pending" && open)
				timer = setTimeout(() => void call({ action: "poll" }), result.wait * 1000);
			if (input.action === "share" || input.action === "unlink") {
				remove = url = "";
				await reload();
			}
		} catch (e) {
			error = String(e);
			if (input.action === "poll") connection = undefined;
		} finally {
			busy = false;
		}
	}
</script>

<details
	ontoggle={(e) => {
		open = e.currentTarget.open;
		if (open) void call({ action: "status" });
		else {
			clearTimeout(timer);
			connection = undefined;
			remove = "";
		}
	}}
>
	<summary><GitPullRequest /> GitHub · {item.github?.length ?? 0} 筆連結</summary>
	{#if open}
		{#each item.github ?? [] as link}
			<div>
				<a href={link.url} target="_blank" rel="noopener noreferrer">{link.url.slice(19)}</a> · {link.state}
				· {new Date(link.checkedAt).toLocaleString()}
				{#if connection?.status === "connected"}<button
						disabled={busy}
						onclick={() => {
							url = link.url;
							void call({ action: "preview", id: item.id, url });
						}}>重新查詢</button
					>{/if}
				{#if remove === link.url}<button
						disabled={busy}
						onclick={() => call({ action: "unlink", id: item.id, url: link.url, approved: true })}
						>確認從工作移除</button
					><button onclick={() => (remove = "")}>取消</button>
				{:else}<button onclick={() => (remove = link.url)}>移除</button>{/if}
			</div>
		{/each}
		{#if error}<p role="alert">{error}</p>
			<button disabled={busy} onclick={() => call({ action: "status" })}>重新檢查</button>{/if}
		{#if connection?.status === "disabled"}<p>主機尚未設定 GitHub App Client ID。</p>
		{:else if connection?.status === "idle"}<p>
				先在 GitHub 安裝 App 並選擇儲存庫。這個瀏覽器可以用裝置碼連結一小時。
			</p>
			<button disabled={busy} onclick={() => call({ action: "begin" })}>連結 GitHub App</button>
			<a href="https://github.com/settings/installations" target="_blank" rel="noopener noreferrer"
				>管理安裝</a
			>
		{:else if connection?.status === "pending"}<p>
				在 <a href="https://github.com/login/device" target="_blank" rel="noopener noreferrer"
					>GitHub 裝置授權</a
				>
				輸入 <strong>{connection.code}</strong>，核對 App 名稱與權限。請勿分享此碼。
			</p>
			<button disabled={busy} onclick={() => call({ action: "disconnect" })}>取消連結</button>
		{:else if connection?.status === "connected"}
			<div>
				已連結至 {new Date(connection.expires).toLocaleTimeString()}
				<button disabled={busy} onclick={() => call({ action: "disconnect" })}>中斷本機連結</button>
			</div>
			<label
				>Issue 或 PR 網址<input
					type="url"
					bind:value={url}
					maxlength="210"
					placeholder="https://github.com/owner/repo/issues/1"
				/></label
			>
			<button
				disabled={busy || !githubWorkUrl.safeParse(url).success}
				onclick={() => call({ action: "preview", id: item.id, url })}>預覽連結</button
			>
			{#if connection.preview && connection.preview.url === url}
				{@const result = connection.preview}
				<p>{result.title} · {result.state}</p>
				<p>本工作區所有成員都能看到網址、狀態與查詢時間，包含私人庫名稱。標題只在此預覽。</p>
				<button
					disabled={busy}
					onclick={() =>
						call({ action: "share", id: item.id, url, proof: result.proof, approved: true })}
					>確認分享連結與狀態</button
				>
			{/if}
		{:else if busy}<p>檢查連線中…</p>{/if}
	{/if}
</details>

<style>
	details {
		margin: 12px 0;
		overflow-wrap: anywhere;
		font-size: 13px;
	}
	summary {
		cursor: pointer;
		display: flex;
		align-items: center;
		gap: 6px;
		font-weight: 600;
	}
	a {
		color: var(--sy-accent);
		text-decoration: underline;
	}
	p,
	div,
	label {
		display: block;
		margin: 9px 0;
		line-height: 1.65;
	}
	input {
		width: 100%;
		padding: 9px;
		margin-top: 6px;
		background: var(--sy-canvas);
		border: 1px solid var(--line);
		color: inherit;
		border-radius: 8px;
	}
	button {
		background: var(--tint);
		color: var(--sy-accent);
		padding: 7px 10px;
		margin: 4px 5px 4px 0;
		border-radius: 8px;
	}
	button:disabled {
		opacity: 0.55;
	}
	strong {
		letter-spacing: 2px;
		font-family: monospace;
		font-size: 16px;
	}
	[role="alert"] {
		color: var(--sy-danger, #dc6b60);
	}
</style>
