<!-- Scrapyard local thinking controls. Apache-2.0. -->
<script lang="ts">
	import {
		sessionControlStateSchema,
		thinkingLevelSchema,
		type SessionControlState,
	} from "@scrapyard/protocol";
	import Brain from "~icons/lucide/brain";
	let {
		sid,
		api,
		disabled,
		save,
	}: {
		sid: string;
		api: (path: string, body?: object) => Promise<unknown>;
		disabled: boolean;
		save: (update: (id: string) => Promise<void>) => Promise<void>;
	} = $props();
	const labels = { off: "關閉", low: "低", medium: "中", high: "高", max: "最高" };
	let settings = $state<SessionControlState>();
	let busy = $state(false),
		failure = $state(false);
	async function request(action: "controls" | "thinking" | "thinking/more", body?: object) {
		if (busy) return;
		busy = true;
		failure = false;
		try {
			const update = async (id: string) => {
				const data = sessionControlStateSchema.parse(
					await api("sessions/" + id + "/" + action, body)
				);
				if (data.sessionId !== id) throw Error("Wrong conversation");
				settings = data;
			};
			if (action === "controls") await update(sid);
			else await save(update);
		} catch {
			failure = true;
		} finally {
			busy = false;
		}
	}
</script>

<details
	ontoggle={(e) => {
		if (e.currentTarget.open && sid) void request("controls");
	}}
>
	<summary><Brain /> 思考強度</summary>
	<fieldset disabled={disabled || busy || (!settings && !!sid)}>
		<select
			aria-label="一般對話思考強度"
			value={settings?.thinkingLevel ?? "medium"}
			onchange={(e) => request("thinking", { level: e.currentTarget.value })}
		>
			{#each thinkingLevelSchema.options as level}<option value={level}
					>{labels[level]} · {level}</option
				>{/each}
		</select>
		<button type="button" onclick={() => request("thinking/more", {})}>增加思考預算</button>
	</fieldset>
	{#if failure}<p role="alert">設定未確認，請重新開啟。</p>
	{:else if busy}<p role="status">同步中…</p>
	{:else if settings}<p role="status">
			下一次回覆 · {labels[settings.thinkingLevel]}{settings.thinkingBudgetBoostChars
				? " · 已加強"
				: ""}
		</p>
	{:else if !sid}<p>選擇後建立對話，保留草稿。</p>{/if}
</details>

<style>
	details {
		font-size: 14px;
		padding: 0 10px;
	}
	summary {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 0;
		cursor: pointer;
	}
	summary::after {
		content: "⌄";
		margin-left: auto;
	}
	details[open] summary::after {
		transform: rotate(180deg);
	}
	fieldset {
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	select,
	button {
		border: 1px solid var(--sy-border);
		border-radius: 8px;
		padding: 6px 8px;
		background: var(--sy-canvas);
		color: inherit;
	}
	button {
		cursor: pointer;
	}
	p {
		font-size: 12px;
		line-height: 1.5;
		margin: 6px 0;
		color: inherit;
	}
</style>
