import { createRequire } from "node:module";
import { dirname } from "node:path";
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { playwright } from "@vitest/browser-playwright";
import Icons from "unplugin-icons/vite";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			adapter: adapter(),
			files: {
				routes: "src/scrapyard/routes",
				hooks: { server: "src/scrapyard/hooks.server" },
				appTemplate: "src/scrapyard/app.html",
			},
			paths: { relative: false },
			csp: { directives: { "frame-ancestors": ["none"] } },
		}),
		Icons({ compiler: "svelte" }),
	],
	define: {
		"import.meta.env.VITE_SCRAPYARD_WORKSPACE": "true",
		__ML_ASSISTANT_MODE__: "false",
	},
	// The sandboxed preview needs the UMD asset, even when npm hoists the package.
	resolve: { alias: { "snapdom-browser": dirname(require.resolve("@zumer/snapdom")) } },
	optimizeDeps: { exclude: ["snapdom-browser"] },
	server: { host: "127.0.0.1", port: 3080 },
	test: {
		include: ["src/**/*.svelte.test.ts"],
		setupFiles: ["./scripts/setups/vitest-setup-client.ts"],
		browser: {
			enabled: true,
			provider: playwright(),
			instances: [{ browser: "chromium", headless: true }],
		},
	},
});
