// Adapted from stablyai/orca. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE.
// RN Web keyboard events are stubs; measure the visual viewport outside the shell, including offsetTop for scrolling.
// Reject zoom geometry because it cannot distinguish keyboard from pinch; 16px inputs avoid focus zoom while preserving accessible pinch zoom. Missing scale means 1 on older WebViews.
export function occlusion(viewport: VisualViewport): number | null {
	if ((viewport.scale ?? 1) !== 1) {
		return null;
	}
	return Math.max(0, window.innerHeight - (viewport.height + viewport.offsetTop));
}

function visualViewport(): VisualViewport | undefined {
	return window.visualViewport ?? undefined;
}

// Duration is zero because shell/browser measurements arrive after the keyboard moves.
export function subscribeSoftKeyboard(
	onShow: (height: number, duration: number) => void,
	onHide: (duration: number) => void,
): () => void {
	let open = currentSoftKeyboardHeight() > 0;
	const read = (height: number): void => {
		if (height > 0) {
			open = true;
			onShow(height, 0);
		} else if (open) {
			open = false;
			onHide(0);
		}
	};
	const viewport = visualViewport();
	if (viewport === undefined) {
		return () => {};
	}
	const measure = (): void => read(occlusion(viewport) ?? 0);
	viewport.addEventListener("resize", measure);
	viewport.addEventListener("scroll", measure);

	return () => {
		viewport.removeEventListener("resize", measure);
		viewport.removeEventListener("scroll", measure);
	};
}

// Seed late subscribers: an already-open keyboard sends no new show event.
export function currentSoftKeyboardHeight(): number {
	return measuredSoftKeyboardHeight() ?? 0;
}

// Null when the page cannot measure the keyboard, so callers keep their keyboard-agnostic behavior instead of reading "none".
export function measuredSoftKeyboardHeight(): number | null {
	const viewport = visualViewport();
	return viewport === undefined ? null : occlusion(viewport);
}
