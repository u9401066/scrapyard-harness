import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { playwright } from "@vitest/browser-playwright";
import Icons from "unplugin-icons/vite";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const harness = require("../../package.json").version;
const web = require("./package.json").version;
const client = require("../../packages/client/package.json").version;
const extension = require("../../packages/vscode-client/package.json").version;
const vsixName = "scrapyard-vscode-client-" + extension + ".vsix";
const bundled = existsSync(new URL("./static/downloads/" + vsixName, import.meta.url));
const publicCert = existsSync(new URL("./static/downloads/scrapyard-https.crt", import.meta.url));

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
			csp: {
				directives: {
					"frame-ancestors": ["none"],
					"base-uri": ["none"],
					"object-src": ["none"],
					"connect-src": ["self"],
					"img-src": ["self", "data:", "blob:"],
					"media-src": ["self", "data:", "blob:"],
					"frame-src": ["self", "blob:"],
					"form-action": ["self"],
					"script-src": ["self"],
					"worker-src": ["self", "blob:"],
					"font-src": ["self", "data:"],
					"style-src": ["self", "unsafe-inline"],
				},
			},
		}),
		Icons({ compiler: "svelte" }),
	],
	define: {
		"import.meta.env.VITE_SCRAPYARD_WORKSPACE": "true",
		"import.meta.env.VITE_SCRAPYARD_RELEASE": JSON.stringify(harness),
		"import.meta.env.VITE_SCRAPYARD_WEB": JSON.stringify(web),
		"import.meta.env.VITE_SCRAPYARD_CLIENT": JSON.stringify(client),
		"import.meta.env.VITE_SCRAPYARD_EXTENSION": JSON.stringify(extension),
		"import.meta.env.VITE_SCRAPYARD_BUNDLED": JSON.stringify(bundled ? "yes" : "no"),
		"import.meta.env.VITE_SCRAPYARD_PUBLIC_CERT": JSON.stringify(publicCert ? "yes" : "no"),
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
