// Adapted from stablyai/orca. Copyright (c) 2026 Lovecast Inc. MIT, see LICENSE.
// Use Orca's shared easing curves and durations for CSS and Web Animations.
import { SHEET_CURVE } from "./content-resize-motion";

export { CONTENT_RESIZE_MS, REDUCED_MOTION_FADE_MS, SHEET_CURVE } from "./content-resize-motion";

export type MotionCurve = readonly [number, number, number, number];

/** Strong ease-out: entrances, exits, press, menus, toasts, fades. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

export function cubicBezierCss(curve: MotionCurve): string {
	return `cubic-bezier(${curve.join(", ")})`;
}
export const EASE_OUT_CSS = cubicBezierCss(EASE_OUT);
export const SHEET_CURVE_CSS = cubicBezierCss(SHEET_CURVE);

export const SHEET_PRESENT_MS = 480;
export const SHEET_DISMISS_MS = 300;

export const REDUCED_MOTION_DISMISS_FADE_MS = 150;
