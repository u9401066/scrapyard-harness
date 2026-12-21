// SPDX-License-Identifier: Apache-2.0
import { base } from "#lib/base";
import type { Renderer } from "./orcaWorkbench";
export async function loadWorkbench(): Promise<Renderer> {
	const url = base + "/orca/renderer.js";
	return import(/* @vite-ignore */ url);
}
