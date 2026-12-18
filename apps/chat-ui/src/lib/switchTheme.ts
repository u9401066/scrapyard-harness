// Modified by Scrapyard Harness from Hugging Face Chat UI (Apache-2.0).
export type ThemePreference = "light" | "dark" | "system";

type ThemeState = {
	preference: ThemePreference;
	isDark: boolean;
	saved: boolean;
};

type ThemeSubscriber = (state: ThemeState) => void;

let currentPreference: ThemePreference = "system";
let stopFollowingSystem: (() => void) | undefined;
let pendingSave = false;
const subscribers = new Set<ThemeSubscriber>();

function notify(preference: ThemePreference, isDark: boolean) {
	for (const subscriber of subscribers) {
		subscriber({ preference, isDark, saved: !pendingSave });
	}
}

export function subscribeToTheme(subscriber: ThemeSubscriber) {
	subscribers.add(subscriber);

	if (typeof document !== "undefined") {
		const preference = getThemePreference();
		const isDark = document.documentElement.classList.contains("dark");
		subscriber({ preference, isDark, saved: !pendingSave });
	} else {
		subscriber({ preference: "system", isDark: false, saved: true });
	}

	return () => {
		subscribers.delete(subscriber);
	};
}

function setMetaThemeColor(isDark: boolean) {
	const metaTheme = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
	if (!metaTheme) return;
	metaTheme.setAttribute("content", isDark ? "rgb(26, 36, 50)" : "rgb(249, 250, 251)");
}

function applyDarkClass(isDark: boolean) {
	const { classList } = document.querySelector("html") as HTMLElement;
	if (isDark) classList.add("dark");
	else classList.remove("dark");
	setMetaThemeColor(isDark);
	notify(currentPreference, isDark);
}

export function getThemePreference(): ThemePreference {
	if (pendingSave) return currentPreference;
	try {
		const raw = typeof window === "undefined" ? null : localStorage.getItem("theme");
		currentPreference = raw === "light" || raw === "dark" ? raw : "system";
	} catch {
		// A browser can block storage while still supporting theme changes.
	}
	return currentPreference;
}

/**
 * Explicitly set the theme preference and apply it immediately.
 * - "light": force light
 * - "dark": force dark
 * - "system": follow the OS preference
 */
export function setTheme(preference: ThemePreference) {
	try {
		localStorage.setItem("theme", preference);
		pendingSave = false;
	} catch {
		pendingSave = true;
	}

	// Each matchMedia call may return a different object. Detach from the
	// previous query before switching to an explicit theme.
	stopFollowingSystem?.();
	stopFollowingSystem = undefined;
	const mql = window.matchMedia("(prefers-color-scheme: dark)");
	currentPreference = preference;
	const resolve = () =>
		applyDarkClass(preference === "dark" || (preference === "system" && mql.matches));
	resolve();
	if (preference === "system") {
		if (typeof mql.addEventListener === "function") {
			mql.addEventListener("change", resolve);
			stopFollowingSystem = () => mql.removeEventListener("change", resolve);
		} else {
			// Preserve the HF fallback for older WebKit.
			mql.addListener(resolve);
			stopFollowingSystem = () => mql.removeListener(resolve);
		}
	}
}

// Backward-compatible toggle used by the sidebar button
export function switchTheme() {
	const html = document.querySelector("html") as HTMLElement;
	const isDark = html.classList.contains("dark");
	const next: ThemePreference = isDark ? "light" : "dark";
	setTheme(next);
}
