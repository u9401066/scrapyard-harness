// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

// The independent renderer runs in our origin. Bind code AND redistribution notices to one build.
export const orcaRelease = {
	tag: "scrapyard-web-v1.1.1",
	files: {
		"scrapyard-orca-web.js": "69e408e84a27641f2a54f3a3750b72602b28d61cd812a4513d39d3ddaa9cd575",
		LICENSE: "ff1b611f80580d49f4b97e93a97b24eb050b0671b26b8afe16341fab699112f3",
		"dependencies.md": "75454606504cb88349fa72dc7d44f1623f54406b423d410e5905df4acd983f89",
	},
} as const;

export function readRenderer(directory: string) {
	const root = resolve(directory);
	if (realpathSync(root) !== root || !lstatSync(root).isDirectory())
		throw new Error("Invalid renderer directory");
	function verified(name: keyof typeof orcaRelease.files) {
		const path = join(root, name);
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.size > 2_000_000) throw new Error("Invalid renderer file");
		const bytes = readFileSync(path);
		if (createHash("sha256").update(bytes).digest("hex") !== orcaRelease.files[name])
			throw new Error("Unverified Orca build or license");
		return bytes.toString("utf8");
	}
	const license = verified("LICENSE");
	const dependencies = verified("dependencies.md");
	return {
		script: verified("scrapyard-orca-web.js"),
		license,
		dependencies,
	};
}

// Cache the exact verified bytes for the process lifetime. Never reopen a checked path to serve it.
let installed: ReturnType<typeof readRenderer> | null | undefined;
export function renderer() {
	if (installed !== undefined) return installed;
	const root = process.env.SCRAPYARD_ORCA_WEB_DIR ?? "orca-web";
	if (root === "off") {
		installed = null;
		return installed;
	}
	try {
		installed = readRenderer(root);
	} catch (cause) {
		if (
			process.env.SCRAPYARD_ORCA_WEB_DIR ||
			(cause as NodeJS.ErrnoException).code !== "ENOENT" ||
			lstatSync(root, { throwIfNoEntry: false })
		) {
			console.error("Orca renderer or notices unavailable or unverified. Using Chat UI.");
		}
		installed = null;
	}
	return installed;
}
