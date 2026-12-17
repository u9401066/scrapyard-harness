<!-- Orca BottomDrawer port for the DOM. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE. -->
<script lang="ts">
	import { onMount, type Snippet } from "svelte";
	import {
		bottomDrawerDismissMotion,
		bottomDrawerDragProgress,
		bottomDrawerOffset,
		bottomDrawerScrim,
		bottomDrawerTravel,
		shouldDismissBottomDrawer,
	} from "./bottom-drawer-drag-motion";
	import { resolveBottomDrawerFillHeight } from "./bottom-drawer-fill-height";
	import {
		REDUCED_MOTION_DISMISS_FADE_MS,
		REDUCED_MOTION_FADE_MS,
		SHEET_CURVE_CSS,
		SHEET_DISMISS_MS,
		SHEET_PRESENT_MS,
	} from "./sheet-motion-values";

	let {
		title,
		subtitle,
		inset,
		onclose,
		children,
	}: {
		title: string;
		subtitle: string;
		inset: number;
		onclose: () => void;
		children: Snippet;
	} = $props();
	let dialog: HTMLDialogElement, sheet: HTMLDivElement, scrim: HTMLButtonElement;
	let height = $state(0);
	let screenHeight = $state(0);
	let progress = $state(1);
	let travel = $derived(bottomDrawerTravel(height, screenHeight));
	let offset = $derived(bottomDrawerOffset(progress, travel));
	let opacity = $derived(bottomDrawerScrim(progress, travel, height));
	let available = $derived(
		resolveBottomDrawerFillHeight({ screenHeight, keyboardInset: inset, topInset: 0 })
	);
	let closing = $state(false);
	let moved = false;
	let drag: { id: number; start: number; last: number; time: number; velocity: number } | undefined;
	let motion: Animation | undefined;

	onMount(() => {
		dialog.showModal();
		const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
		const duration = reduced ? REDUCED_MOTION_FADE_MS : SHEET_PRESENT_MS;
		const options = { duration, easing: SHEET_CURVE_CSS };
		motion = sheet.animate(
			reduced
				? [{ opacity: 0 }, { opacity: 1 }]
				: [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
			options
		);
		scrim.animate([{ opacity: 0 }, { opacity: 1 }], options);
		const desktop = matchMedia("(min-width: 768px)");
		const closeOnResize = () => {
			if (desktop.matches) close();
		};
		desktop.addEventListener("change", closeOnResize);
		return () => {
			desktop.removeEventListener("change", closeOnResize);
			motion?.cancel();
			dialog.close();
		};
	});

	function close(velocity = 0) {
		if (closing) return;
		closing = true;
		drag = undefined;
		const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
		const release = bottomDrawerDismissMotion(offset, velocity, travel, SHEET_DISMISS_MS);
		const options = {
			duration: reduced ? REDUCED_MOTION_DISMISS_FADE_MS : release.duration,
			easing: `cubic-bezier(${release.x1},${release.y1},0.2,1)`,
			fill: "forwards" as const,
		};
		const start = getComputedStyle(sheet).transform;
		motion?.cancel();
		motion = sheet.animate(
			reduced
				? [{ opacity: 1 }, { opacity: 0 }]
				: [{ transform: start }, { transform: `translateY(${travel}px)` }],
			options
		);
		scrim.animate([{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }], options);
		motion.onfinish = () => {
			dialog.close();
			onclose();
		};
	}
	function begin(e: PointerEvent & { currentTarget: HTMLButtonElement }) {
		if (closing || !e.isPrimary || e.button !== 0) return;
		motion?.cancel();
		e.currentTarget.setPointerCapture(e.pointerId);
		moved = false;
		drag = { id: e.pointerId, start: e.clientY, last: e.clientY, time: e.timeStamp, velocity: 0 };
	}
	function move(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return;
		const elapsed = e.timeStamp - drag.time;
		moved ||= Math.abs(e.clientY - drag.start) > 5;
		if (elapsed > 0) drag.velocity = (1000 * (e.clientY - drag.last)) / elapsed;
		drag.last = e.clientY;
		drag.time = e.timeStamp;
		progress = bottomDrawerDragProgress(e.clientY - drag.start, travel);
	}
	function finish(e: PointerEvent) {
		if (!drag || drag.id !== e.pointerId) return;
		const velocity = e.timeStamp - drag.time > 100 ? 0 : drag.velocity;
		drag = undefined;
		if (e.type === "pointerup" && shouldDismissBottomDrawer(offset, velocity, height)) {
			close(velocity);
		} else {
			if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
				motion = sheet.animate(
					[{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
					{ duration: SHEET_DISMISS_MS, easing: SHEET_CURVE_CSS }
				);
			}
			progress = 1;
		}
	}
</script>

<svelte:window bind:innerHeight={screenHeight} />
<dialog
	bind:this={dialog}
	aria-label={title}
	oncancel={(event) => {
		event.preventDefault();
		close();
	}}
>
	<button
		bind:this={scrim}
		type="button"
		tabindex="-1"
		class="backdrop"
		aria-label="關閉面板"
		style:opacity
		onclick={() => close()}
	></button>
	<div
		bind:this={sheet}
		inert={closing}
		bind:clientHeight={height}
		class="sheet"
		style:transform={`translateY(${offset}px)`}
		style:margin-bottom={`${inset}px`}
		style:--available={`${available}px`}
	>
		<div class="heading">
			<button
				class="grip"
				type="button"
				aria-label="向下滑動或按一下關閉"
				onpointerdown={begin}
				onpointermove={move}
				onpointerup={finish}
				onpointercancel={finish}
				onlostpointercapture={finish}
				onclick={(e) => {
					if (e.detail === 0 || !moved) close();
				}}><span></span></button
			>
			<div class="titles">
				<h2>{title}</h2>
				<p>{subtitle}</p>
			</div>
			<button class="done" type="button" onclick={() => close()}>完成</button>
		</div>
		<div class="body">{@render children()}</div>
	</div>
</dialog>

<style>
	dialog {
		position: fixed;
		inset: 0;
		margin: 0;
		max-width: none;
		max-height: none;
		width: 100%;
		height: 100dvh;
		background: transparent;
		color: var(--sy-text);
		padding: 0;
		border: 0;
		overflow: hidden;
		overscroll-behavior: contain;
	}
	dialog[open] {
		display: flex;
		align-items: end;
	}
	dialog::backdrop {
		background: transparent;
	}
	.backdrop {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		background: rgb(5 15 14 / 0.38);
		cursor: default;
	}
	.sheet {
		position: relative;
		display: flex;
		flex-direction: column;
		max-height: min(88dvh, calc(var(--available) - env(safe-area-inset-top)));
		width: 100%;
		background: var(--sy-canvas);
		border-radius: 24px 24px 0 0;
		box-shadow: 0 -8px 40px #0001;
		padding: 0 max(18px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom))
			max(18px, env(safe-area-inset-left));
	}
	.heading {
		position: relative;
		display: flex;
		align-items: center;
		padding: 23px 0 14px;
		gap: 12px;
	}
	.grip {
		position: absolute;
		display: grid;
		place-items: center;
		width: 48%;
		height: 32px;
		top: 0;
		left: 26%;
		touch-action: none;
		cursor: grab;
	}
	.grip span {
		width: 38px;
		height: 5px;
		border-radius: 10px;
		background: color-mix(in srgb, var(--sy-muted) 30%, transparent);
	}
	.titles {
		flex: 1;
		min-width: 0;
	}
	h2 {
		font-size: 1.15rem;
		font-weight: 650;
	}
	p {
		color: var(--sy-muted);
		font-size: 0.82rem;
		white-space: nowrap;
		text-overflow: ellipsis;
		overflow: hidden;
		margin-top: 2px;
	}
	.done {
		color: var(--sy-accent);
		min-height: 44px;
		min-width: 44px;
		font-weight: 600;
	}
	.body {
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}
</style>
