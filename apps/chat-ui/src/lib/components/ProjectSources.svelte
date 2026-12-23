<!-- Scrapyard project sources and snapshot publication, Apache-2.0. -->
<script module lang="ts">
	import type { ProjectAccount, ProjectChallenge, ProjectProvider } from "@scrapyard/protocol";
	import type { SourceTarget } from "./ProjectEditor.svelte";

	export type ProjectTarget = SourceTarget;
	export type ProjectAccess = Record<
		ProjectProvider,
		{
			connection?: ProjectChallenge;
			account?: ProjectAccount;
			page: number;
		}
	>;
</script>

<script lang="ts">
	import {
		githubProjectSchema,
		gitlabProjectSchema,
		gitlabSlugSchema,
		portableProjectPath,
		projectLimits,
		projectNameSchema,
		type ProjectCatalog,
		type ProjectPreview,
		type ProjectSourceRequest,
		type ProjectStatus,
		type WorkspaceSession,
	} from "@scrapyard/protocol";
	import Github from "~icons/bi/github";
	import Gitlab from "~icons/lucide/gitlab";
	import Search from "~icons/lucide/search";
	import Folder from "~icons/lucide/folder-open";
	import Flask from "~icons/lucide/flask-conical";
	import Lock from "~icons/lucide/lock-keyhole";
	import Globe from "~icons/lucide/globe";
	import Arrow from "~icons/lucide/arrow-right";
	import Check from "~icons/lucide/check";
	import { tick, untrack } from "svelte";

	let {
		api,
		run,
		added,
		sessions,
		project,
		target,
		connectors,
		access = $bindable(),
	}: {
		api: <T>(path: string, body?: object) => Promise<T>;
		run: (label: string, work: () => Promise<void>) => Promise<void>;
		added: (id: string) => Promise<void>;
		sessions: WorkspaceSession[];
		project: ProjectStatus | undefined;
		target: SourceTarget;
		connectors: ProjectCatalog["connectors"];
		access: ProjectAccess;
	} = $props();
	const providers = {
		github: {
			id: "github",
			icon: Github,
			label: "GitHub",
			cli: "GitHub CLI",
			host: "github.com",
			schema: githubProjectSchema,
		},
		gitlab: {
			id: "gitlab",
			icon: Gitlab,
			label: "GitLab",
			cli: "glab",
			host: "gitlab.com",
			schema: gitlabProjectSchema,
		},
	} as const;
	const choices = [
		{ id: "local", icon: Folder, label: "本機" },
		providers.github,
		providers.gitlab,
		{ id: "demo", icon: Flask, label: "測試專案" },
	] as const;
	const send = <T,>(req: ProjectSourceRequest) => api<T>("workspace/projects/source", req);
	let mode = $state<Exclude<SourceTarget, "all">>(
		untrack(() =>
			project
				? project.provider === "gitlab"
					? "gitlab"
					: "github"
				: target === "all"
					? "demo"
					: target
		)
	);
	let provider = $derived(mode === "gitlab" ? providers.gitlab : providers.github);
	let blocked = $derived(connectors?.[provider.id] === false);
	let isRemote = $derived(mode === "github" || mode === "gitlab");
	let scope = $derived(mode === "gitlab" ? { provider: "gitlab" as const } : {});
	let connection = $derived(access[provider.id].connection);
	let account = $derived(access[provider.id].account);
	let page = $derived(access[provider.id].page);
	let local = $state(untrack(() => (mode === "demo" ? "temperature-lab" : ""))),
		source = $state("");
	let remote = $derived.by(() => {
		const path = source.trim();
		const prefix = "https://" + provider.host + "/";
		if (/^(?:gitlab|github)\.com\//i.test(path)) return "";
		return (path.toLowerCase().startsWith(prefix) ? path.slice(prefix.length) : path)
			.replace(/\/$/, "")
			.replace(/\.git$/, "");
	});
	let validSource = $derived(provider.schema.safeParse(remote).success);
	let folder = $derived(local || (validSource ? remote.split("/").at(-1) : "") || "");
	let valid = $derived(projectNameSchema.safeParse(folder).success);
	let picker = $state<HTMLInputElement>();
	let candidates = $state.raw<{ path: string; file: File }[]>([]),
		skipped = $state(0),
		progress = $state("");
	let excluded = $state<string[]>([]);
	let files = $derived.by(() => {
		const blocked = new Set(excluded);
		return candidates.filter((item) => !blocked.has(item.path));
	});
	let total = $derived(files.reduce((acc, item) => acc + item.file.size, 0));
	let overflow = $derived(total > projectLimits.bytes || files.length > projectLimits.files);
	let search = $state(""),
		visibility = $state<"private" | "public">("private");
	let name = $state(""),
		sessionId = $state(""),
		sha = $state("");
	let checkpoints = $state<{ sha: string; label: string }[]>([]);
	type Publication = { provider?: ProjectProvider; url: string; sha: string; visibility: string };
	let preview = $state<ProjectPreview>(),
		confirm = $state(""),
		receipt = $state<Publication>();
	let download = $derived(name || project?.repoId.split("/").at(-1) || "");
	let validDownload = $derived(
		projectNameSchema.safeParse(download).success &&
			(mode !== "gitlab" || gitlabSlugSchema.safeParse(download).success)
	);
	let heading = $state<HTMLElement>();
	let active = $derived(
		sessions.filter((s) => s.repoId === project?.repoId && s.workflowMode === "ACT")
	);
	function pick(next: typeof mode) {
		if (next === mode || preview || receipt) return;
		mode = next;
		source = "";
		search = "";
		visibility = "private";
		confirm = "";
		local = next === "demo" ? "temperature-lab" : "";
		candidates = [];
		excluded = [];
		skipped = 0;
	}
	function verifyProvider(result: { provider?: ProjectProvider }) {
		if ((result.provider ?? "github") !== provider.id) {
			throw Error("平台回覆不符，請重新確認來源與授權。");
		}
	}
	function select(filesList: FileList | null) {
		let input = Array.from(filesList ?? []);
		let top = input[0]?.webkitRelativePath.split("/")[0] ?? "";
		local = projectNameSchema.safeParse(top).success ? top : "";
		excluded = [];
		candidates = input.flatMap((file) => {
			const path = file.webkitRelativePath.slice(top.length + 1);
			return top &&
				file.webkitRelativePath.startsWith(top + "/") &&
				portableProjectPath(path) &&
				file.size <= projectLimits.batch
				? [{ path, file }]
				: [];
		});
		skipped = input.length - files.length;
	}
	async function upload() {
		const { proof } = await send<{ proof: string }>({
			action: "begin",
			name: folder,
			count: files.length,
			bytes: total,
			approved: true,
		});
		try {
			let batch: { path: string; data: string }[] = [],
				size = 0;
			async function flush() {
				const { received } = await send<{ received: number }>({
					action: "batch",
					proof,
					files: batch,
				});
				progress = received + " / " + files.length + " 個檔案";
				batch = [];
				size = 0;
			}
			for (const { path, file } of files) {
				if (size + file.size > projectLimits.batch || batch.length === 100) await flush();
				const data = new Uint8Array(await file.arrayBuffer());
				let raw = "";
				for (let i = 0; i < data.length; i += 8192)
					raw += String.fromCharCode(...data.subarray(i, i + 8192));
				batch.push({ path, data: btoa(raw) });
				size += file.size;
			}
			if (batch.length) await flush();
			return await send<{ repoId: string }>({ action: "finish", proof });
		} catch (e) {
			await send({ action: "cancel", proof });
			throw e;
		} finally {
			progress = "";
		}
	}
	function create() {
		if (!valid || (isRemote && !validSource)) return;
		void run("正在建立專案", async () => {
			const result =
				mode === "local"
					? await upload()
					: await send<{ repoId: string }>(
							mode === "demo"
								? { action: "demo", approved: true, name: folder }
								: {
										action: "clone",
										...scope,
										approved: true,
										name: folder,
										source: remote,
										...(!blocked && account && connection ? { proof: connection.proof } : {}),
									}
						);
			await added(result.repoId);
		});
	}
	function connect() {
		if (blocked) return;
		void run("正在要求核准", async () => {
			const challenge = await send<ProjectChallenge>({
				action: "connect",
				...scope,
				approved: true,
			});
			verifyProvider(challenge);
			access[provider.id] = { connection: challenge, page: 1 };
		});
	}
	function list(n: number) {
		void run("正在讀取 " + provider.label, async () => {
			if (blocked || !connection) return;
			const result = await send<ProjectAccount>({
				action: "repos",
				...scope,
				proof: connection.proof,
				page: n,
			});
			verifyProvider(result);
			if (
				result.owner.includes("/") ||
				!provider.schema.safeParse(result.owner + "/project").success ||
				(account && account.owner !== result.owner) ||
				result.repos.some((repo) => !provider.schema.safeParse(repo.source).success)
			) {
				throw Error("帳號或儲存庫來源已變更，請重新連線。");
			}
			access[provider.id] = { connection, account: result, page: n };
			search = "";
			source = "";
			local = "";
		});
	}
	function disconnect() {
		void run("正在中斷連線", async () => {
			if (preview) await send({ action: "cancel", ...scope, proof: preview.proof });
			if (connection) await send({ action: "cancel", ...scope, proof: connection.proof });
			access[provider.id] = { page: 1 };
			preview = undefined;
			confirm = "";
			source = "";
			local = "";
			search = "";
			visibility = "private";
		});
	}
	function versions(id: string) {
		sessionId = id;
		sha = "";
		checkpoints = [];
		if (id)
			void run("正在讀取版本", async () => {
				checkpoints = (await api<typeof checkpoints>("sessions/" + id + "/checkpoints")).reverse();
				sha = checkpoints[0]?.sha ?? "";
			});
	}
	function prepare() {
		void run("正在檢查快照", async () => {
			if (blocked || !validDownload || !project?.head || !connection || !account) return;
			const revision = sessionId ? sha : project.head;
			const result = await send<ProjectPreview>({
				action: "preview",
				...scope,
				repoId: project.repoId,
				sha: revision,
				...(sessionId ? { sessionId } : {}),
				proof: connection.proof,
				name: download,
				visibility,
			});
			verifyProvider(result);
			if (
				result.destination !== account.owner + "/" + download ||
				result.visibility !== visibility ||
				result.sha !== revision
			) {
				throw Error("目的地、公開範圍或版本不符，請重新複核快照。");
			}
			preview = result;
			confirm = "";
			await tick();
			heading?.scrollIntoView({ block: "nearest" });
		});
	}
	function cancel() {
		void run("正在取消預覽", async () => {
			if (preview) await send({ action: "cancel", ...scope, proof: preview.proof });
			preview = undefined;
			confirm = "";
		});
	}
	function publish() {
		void run("正在建立 " + provider.label + " 儲存庫", async () => {
			if (blocked || !preview || confirm !== preview.destination) return;
			verifyProvider(preview);
			const result = await send<Publication>({
				action: "publish",
				...scope,
				proof: preview.proof,
				approved: true,
				confirm,
				visibility: preview.visibility,
			});
			preview = undefined;
			confirm = "";
			if (
				(result.provider ?? "github") !== provider.id ||
				result.visibility !== visibility ||
				result.url !== "https://" + provider.host + "/" + account?.owner + "/" + download
			) {
				throw Error("發布結果無法核對，請先到 " + provider.label + " 檢查，勿重複建立。");
			}
			receipt = result;
		});
	}
</script>

{#snippet challenge(item: ProjectChallenge)}
	<div class="challenge">
		<strong
			>請在編輯器核對 {provider.label}
			{preview ? "發布" : "連線"}碼 <code>{item.code}</code></strong
		>
		<div class="bar">
			{#each ["vscode", "vscode-insiders"] as scheme}<a
					href={scheme +
						"://scrapyard.scrapyard-vscode-client/review-" +
						provider.id +
						"?code=" +
						encodeURIComponent(item.code)}
					>{scheme === "vscode" ? "在 VS Code 核對" : "使用 Insiders"}</a
				>{/each}
		</div>
		<small>5 分鐘內有效。請確認平台、帳號與權限後再核准。</small>
	</div>
{/snippet}
{#snippet auth()}
	{#if blocked}
		<div class="bar">
			<button disabled><provider.icon />連線 {provider.label}</button>
			<small class="warn"
				>主機未啟用 {provider.label} 連線，僅能複製公開儲存庫。私人存取與發布需管理員啟用 {provider.cli}。</small
			>
		</div>
	{:else if account}
		<div class="bar connected">
			<provider.icon /><strong>{provider.label} · {account.owner}</strong><small
				>讀取授權 15 分鐘</small
			><button class="quiet" onclick={disconnect}>中斷連線</button>
		</div>
	{:else if connection}
		{@render challenge(connection)}
		<div class="bar">
			<button class="primary" onclick={() => list(1)}>已核准，載入儲存庫</button><button
				onclick={disconnect}>取消連線</button
			>
		</div>
	{:else}
		<div class="bar">
			<button onclick={connect}><provider.icon />連線 {provider.label}</button><small
				>透過 VS Code 核准主機的 {provider.cli} 帳號。發布需另行核准。</small
			>
		</div>
	{/if}
{/snippet}
<section class="sources">
	{#if !preview && !receipt}
		<div
			class="choices"
			class:publishing={!!project}
			role="group"
			aria-label={project ? "發布平台" : "加入來源"}
		>
			{#each project ? [providers.github, providers.gitlab] : choices as option}
				<button aria-pressed={mode === option.id} onclick={() => pick(option.id)}>
					<option.icon />{option.label}
				</button>
			{/each}
		</div>
	{/if}
	{#if project}
		<h3 bind:this={heading}><provider.icon />匯出至 {provider.label}</h3>
		<p>{project.repoId} · 在 {provider.host} 個人帳號建立新儲存庫。來源與之後的變更不會同步。</p>
		{#if receipt}
			<div class="challenge">
				<strong><Check />已發布 · {receipt.visibility === "private" ? "私人" : "公開"}</strong><a
					href={receipt.url}
					target="_blank"
					rel="noopener noreferrer">{receipt.url}</a
				><code>{receipt.sha.slice(0, 12)}</code>
			</div>
		{:else if preview}
			<div class="summary" class:warn={preview.visibility === "public"}>
				<strong
					>{preview.visibility === "private" ? "私人儲存庫" : "公開儲存庫，任何人都能讀取"} · {provider.host}/{preview.destination}</strong
				>
				<div>
					來源 {preview.sha.slice(0, 12)} · {preview.paths.length} 個檔案 · {Math.ceil(
						preview.bytes / 1024
					)} KiB · 排除 {preview.excluded} 項
				</div>
				<details>
					<summary>核對將發布的檔案</summary>
					<ul>
						{#each preview.paths as path}<li>{path}</li>{/each}
					</ul>
				</details>
			</div>
			<p>請自行核對檔案內容與授權。掃描無法辨認所有機密。只推送這份快照，不含舊歷史。</p>
			{@render challenge(preview)}
			<label
				>輸入 {preview.destination} 確認<input
					autocomplete="off"
					bind:value={confirm}
					placeholder={preview.destination}
				/></label
			>
			<div class="bar">
				<button onclick={cancel}>取消預覽</button><button
					class="primary"
					class:public={preview.visibility === "public"}
					disabled={blocked || confirm !== preview.destination}
					onclick={publish}
					>{preview.visibility === "private" ? "確認私人發布" : "確認公開發布"}</button
				>
			</div>
		{:else}
			{@render auth()}
			<label
				>匯出來源<select value={sessionId} onchange={(e) => versions(e.currentTarget.value)}>
					<option value="">專案 HEAD · {project.head?.slice(0, 8)}</option>
					{#each active as s}<option value={s.id}>ACT 對話 · {s.title || s.id.slice(0, 8)}</option
						>{/each}</select
				></label
			>
			{#if sessionId}
				{#if checkpoints.length}<label
						>Checkpoint<select bind:value={sha}
							>{#each checkpoints as cp}<option value={cp.sha}
									>{cp.sha.slice(0, 8)} · {cp.label}</option
								>{/each}</select
						></label
					>
				{:else}<p>這個對話還沒有可匯出的 checkpoint。</p>{/if}
			{:else}<small
					>不含未提交修改或對話工作樹。若要帶走 Agent 的成果，請選 ACT 對話的 checkpoint。</small
				>{/if}
			<label>新儲存庫名稱<input bind:value={name} placeholder={download} /></label>
			{#if !validDownload}<small class="warn">請用 {provider.label} 可接受的單層儲存庫名稱。</small
				>{/if}
			<div class="bar">
				<button aria-pressed={visibility === "private"} onclick={() => (visibility = "private")}
					><Lock />私人</button
				>
				<button aria-pressed={visibility === "public"} onclick={() => (visibility = "public")}
					><Globe />公開</button
				>
				<button
					class="primary"
					disabled={blocked || !account || !validDownload || (!!sessionId && !sha)}
					onclick={prepare}>預覽匯出 <Arrow /></button
				>
			</div>
		{/if}
	{:else}
		{#if mode === "demo"}
			<div class="sample">
				<Flask />
				<div>
					<h3>溫度換算練習</h3>
					<p>用不需下載依賴的 Node.js 小專案，試跑兩個測試，再請 Agent 加入反向換算。</p>
				</div>
			</div>
			<div class="meta"><code>node --test</code><span>5 個檔案</span><span>main 分支</span></div>
		{:else if mode === "local"}
			<h3>從這台裝置匯入</h3>
			<p>建立獨立副本，不改寫或同步原資料夾。上傳前請展開清單，取消勾選私有檔案。</p>
			<input
				bind:this={picker}
				hidden
				aria-label="選擇本機資料夾"
				type="file"
				webkitdirectory
				multiple
				onchange={(e) => select(e.currentTarget.files)}
			/>
			<div class="bar">
				<button onclick={() => picker?.click()}><Folder />選擇資料夾</button
				>{#if candidates.length || skipped}<span>{candidates.length + skipped} 個檔案</span>{/if}
			</div>
			<small
				>不套用
				.gitignore，請檢查清單。略過隱藏檔（保留部分專案規則）、常見機密、依賴、建置目錄與超過 512
				KiB 的單檔。最多 1,000 個檔案、16 MiB。</small
			>
			{#if candidates.length || skipped}
				<details>
					<summary
						>{files.length} 個檔案 · {Math.ceil(total / 1024)} KiB · 略過 {skipped +
							excluded.length} 項</summary
					>
					<ul>
						{#each candidates as entry}<li>
								<label class="file"
									><input
										type="checkbox"
										checked={!excluded.includes(entry.path)}
										onchange={(e) => {
											excluded = e.currentTarget.checked
												? excluded.filter((p) => p !== entry.path)
												: [...excluded, entry.path];
										}}
									/>{entry.path}</label
								>
							</li>{/each}
					</ul>
				</details>
				{#if overflow}<p class="warn">超出上限，請改選較小的資料夾。</p>{/if}
			{/if}
			{#if progress}<p role="status">{progress}</p>{/if}
		{:else}
			{@render auth()}
			{#if account && !blocked}
				<label class="search"
					><Search /><input
						type="search"
						aria-label="篩選本頁專案"
						placeholder="篩選本頁專案"
						bind:value={search}
					/></label
				>
				<div class="results">
					{#each account.repos.filter((r) => r.source
							.toLowerCase()
							.includes(search.toLowerCase())) as r}
						<button
							aria-pressed={source === r.source}
							onclick={() => {
								source = r.source;
								local = "";
							}}
							><provider.icon /><span>{r.source}</span><small>{r.private ? "私人" : "公開"}</small
							></button
						>
					{:else}<small>本頁沒有相符的專案。</small>{/each}
				</div>
				<div class="bar">
					<button disabled={page === 1} onclick={() => list(page - 1)}>上一頁</button><small
						>第 {page} 頁</small
					><button disabled={!account.more || page >= 100} onclick={() => list(page + 1)}
						>下一頁</button
					>
				</div>
			{/if}
			<label
				>{mode === "gitlab" ? "GitLab 群組或使用者／專案" : "GitHub 擁有者／專案"}<input
					placeholder={mode === "gitlab" ? "group/subgroup/repository" : "owner/repository"}
					bind:value={source}
					autocomplete="off"
				/></label
			>
			{#if source && !validSource}<p class="warn">
					請填入 {mode === "gitlab" ? "群組／子群組／專案" : "owner/repository"} 或 https://{provider.host}/
					網址，勿輸入網址參數或密鑰。
				</p>{/if}
			<small
				>從 {provider.host} 複製預設分支，不執行安裝腳本。{!account && !blocked
					? "公開儲存庫可直接複製，私人專案需先連線。"
					: ""}</small
			>
		{/if}
		<label
			>本機名稱<input
				placeholder={isRemote ? folder : "my-project"}
				bind:value={local}
				autocomplete="off"
			/></label
		>
		{#if folder && !valid}<small class="warn">名稱須為單層，請用英數、連字號或底線。</small>{/if}
		<div class="bar create">
			<button
				class="primary"
				disabled={!valid ||
					(isRemote && !validSource) ||
					(mode === "local" && (!files.length || overflow))}
				onclick={create}
				>{mode === "demo"
					? "建立測試專案"
					: mode === "local"
						? "確認匯入副本"
						: "確認複製專案"}<Arrow /></button
			><small>共用工作區成員均可存取。</small>
		</div>
		{#if mode === "local"}
			<details>
				<summary>想要持續同步本機 Git？</summary>
				<p>
					若資料夾和 Harness 在同一台主機，請在原 Git 專案根目錄執行下方指令。執行前先設好
					SCRAPYARD_REPOSITORY_ROOT，並填入新的本機名稱。重新掃描後，按「同步上游」即可抓取原資料夾的新提交。
				</p>
				{#if valid}
					{@const linkCommand =
						'git clone --no-local --single-branch -- "$PWD" "$' +
						"{SCRAPYARD_REPOSITORY_ROOT:?請先設定專案根目錄}/" +
						folder +
						'"'}
					<code>{linkCommand}</code><button
						onclick={() => run("正在複製", () => navigator.clipboard.writeText(linkCommand))}
						>複製連結指令</button
					>
				{/if}
			</details>
		{/if}
		<details>
			<summary>連結伺服器上的資料夾與手動操作</summary>
			<p>
				把可信任的 Git 專案放在 Harness 主機的 SCRAPYARD_REPOSITORY_ROOT 內，確認已有初始
				commit，再按「重新掃描」。主機會直接使用該儲存庫，對話仍在隔離工作樹執行。
			</p>
			{#if isRemote && valid && validSource}
				{@const cmd =
					"git clone -- https://" +
					provider.host +
					"/" +
					remote +
					'.git "$' +
					"{SCRAPYARD_REPOSITORY_ROOT:?請先設定專案根目錄}/" +
					folder +
					'"'}
				<code>{cmd}</code><button
					onclick={() => run("正在複製", () => navigator.clipboard.writeText(cmd))}>複製指令</button
				>
			{/if}
			<p>
				要追蹤上游，先確認分支再執行 <code>git branch --set-upstream-to=origin/main main</code>。
			</p>
		</details>
	{/if}
</section>

<style>
	.sources,
	.challenge,
	.summary,
	label {
		display: grid;
		gap: 12px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.sources {
		padding: 4px 0 12px;
		grid-template-columns: minmax(0, 1fr);
		color: var(--ink);
	}
	.choices {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 8px;
		margin-bottom: 6px;
	}
	.choices.publishing {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.choices button {
		padding: 12px 8px;
	}
	.choices button[aria-pressed="true"] {
		box-shadow: inset 0 -2px var(--ok);
	}
	.search {
		display: flex;
		align-items: center;
		position: relative;
	}
	.search :global(svg) {
		width: 16px;
		height: 16px;
		position: absolute;
		left: 10px;
		color: var(--quiet);
		pointer-events: none;
	}
	.search input {
		padding-left: 36px;
	}
	.connected {
		padding: 8px 10px;
		border-radius: 8px;
		background: var(--tint);
	}
	.bar,
	.meta,
	h3,
	.sample,
	strong,
	button {
		display: flex;
		gap: 8px;
		align-items: center;
		flex-wrap: wrap;
	}
	.sample {
		flex-wrap: nowrap;
		align-items: flex-start;
		gap: 14px;
		margin-top: 6px;
	}
	.sample :global(svg) {
		width: 25px;
		height: 25px;
		color: var(--ok);
		margin-top: 2px;
	}
	h3,
	strong {
		font-weight: 600;
	}
	h3 {
		font-size: 16px;
	}
	p,
	small,
	.meta,
	details {
		line-height: 1.65;
		color: var(--quiet);
		font-size: 13px;
	}
	.meta {
		gap: 16px;
	}
	.meta code {
		padding: 3px 8px;
		background: var(--sub);
		border-radius: 6px;
		color: var(--ink);
	}
	label {
		gap: 5px;
		font-size: 13px;
		font-weight: 500;
	}
	button,
	input,
	select {
		min-width: 0;
		border-radius: 10px;
		border: 1px solid var(--line);
		font-size: 13px;
		color: var(--ink);
		background: var(--paper);
		padding: 9px 12px;
		max-width: 100%;
	}
	input,
	select {
		width: 100%;
	}
	.file {
		display: flex;
		align-items: center;
		padding: 2px 0;
		cursor: pointer;
	}
	.file input {
		width: 16px;
		height: 16px;
		accent-color: var(--ok);
		flex: none;
	}
	button {
		cursor: pointer;
		justify-content: center;
		font-weight: 500;
	}
	button:hover:not(:disabled),
	button[aria-pressed="true"] {
		background: var(--tint);
		border-color: var(--ok);
		color: var(--ok);
	}
	button.primary {
		background: var(--ok);
		color: var(--paper);
		border-color: transparent;
	}
	button.primary:hover:not(:disabled) {
		background: var(--ok);
		color: var(--paper);
		opacity: 0.9;
	}
	button.public,
	button.public:hover:not(:disabled) {
		background: #a53c2b;
	}
	button:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}
	:is(input, button, select, summary, a):focus-visible {
		outline: 2px solid var(--ok);
		outline-offset: 2px;
	}
	.quiet {
		padding: 3px 9px;
		margin-left: auto;
	}
	.sources :global(svg) {
		flex-shrink: 0;
	}
	.sources button :global(svg),
	.bar :global(svg),
	strong :global(svg) {
		width: 16px;
		height: 16px;
	}
	.challenge,
	.summary {
		border-radius: 12px;
		border: 1px solid var(--line);
		background: var(--sub);
		padding: 14px;
		gap: 8px;
	}
	.challenge code {
		font-size: 15px;
		letter-spacing: 0.06em;
	}
	a {
		color: var(--ok);
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.warn {
		color: var(--warn);
	}
	.results,
	ul {
		display: grid;
		gap: 5px;
		overflow: auto;
		max-height: 170px;
		grid-template-columns: minmax(0, 1fr);
	}
	.results button {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		text-align: left;
		overflow-wrap: anywhere;
	}
	summary {
		cursor: pointer;
		font-weight: 500;
	}
	details {
		border-top: 1px solid var(--line);
		padding-top: 10px;
		margin-top: 4px;
	}
	details p,
	ul {
		margin-top: 8px;
	}
	@media (max-width: 565px) {
		.choices button {
			flex-direction: column;
			font-size: 12px;
			padding: 10px 1px;
			gap: 5px;
		}
		.choices {
			gap: 5px;
		}
		.choices.publishing button {
			flex-direction: row;
		}
		.meta {
			gap: 8px;
		}
		.bar {
			gap: 6px;
		}
		.create {
			flex-wrap: nowrap;
		}
		.create button {
			flex: none;
		}
	}
</style>
