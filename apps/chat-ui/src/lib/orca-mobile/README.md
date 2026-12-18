# Orca mobile components for Scrapyard Web

Selected source from [stablyai/orca at 2ba765b](https://github.com/stablyai/orca/tree/2ba765bc0ebedd4da8f090b03a5af4794e42ebc1)
is distributed under the [MIT License](LICENSE), copyright (c) 2026 Lovecast Inc.
Scrapyard adapted these files for the browser. The SvelteKit layout links to
the bundled license. The local regression tests cover the integration.

## Source map

All paths in the middle column are relative to that revision of Orca.
The import selected these files before applying the Svelte adaptations.
The original UI uses React Native, Expo and Reanimated. The Web port uses
Svelte, native dialogs, Pointer Events, the Visual Viewport API and CSS.

| Local file                                                     | Upstream source                                                                           | Local changes                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MobileHomeTabBar.svelte`                                      | `mobile/src/home/tabs/MobileHomeTabBar.tsx`, `mobile/src/home/tabs/MobileHomeMoreTab.tsx` | Ported the tab/button and More slot, badge layout and dot glyph. Harness supplies project views, pending decisions, blocked task counts and shortcuts. Scrapyard 0.42 adds a direct workflow destination with short visible labels and full accessible names. |
| `BottomDrawer.svelte`                                          | Scrapyard browser adapter for the Orca drawer utilities below                             | Modal focus, keyboard dismissal, pointer capture and reduced-motion Web Animations.                                                                                                                                                                           |
| `bottom-drawer-drag-motion.ts`, `bottom-drawer-fill-height.ts` | `mobile/src/components/bottom-drawer/` with the same filenames                            | Keep the travel, rubber band, projection, scrim, release and height calculations. Remove Reanimated worklet directives.                                                                                                                                       |
| `content-resize-motion.ts`, `sheet-motion-values.ts`           | `mobile/src/components/motion/` with the same filenames                                   | Keep CSS curves and durations. Omit the unused native spring.                                                                                                                                                                                                 |
| `keyboard-occlusion.web.ts`                                    | `mobile/src/platform/keyboard/keyboard-occlusion.web.ts`                                  | Keep browser viewport measurements and subscriptions. Remove the React hook and native host bridge.                                                                                                                                                           |
| `MobileDiffReviewFilesSheet.svelte`                            | `mobile/src/source-control/review/diff-screen/MobileDiffReviewFilesSheet.tsx`             | Ported tree filtering, collapse and selection to immutable checkpoint paths. Preserve path identity and the server's file order within folders.                                                                                                               |
| `source-control-tree.ts`                                       | `src/shared/source-control/listing/source-control-tree.ts`                                | Keep generic tree construction, compaction and flattening. Use numeric browser collation and omit Git staging operations.                                                                                                                                     |
| `quick-open-path-search.ts`                                    | `src/shared/quick-open/quick-open-path-search.ts`                                         | Extracted the composed Unicode substring search functions.                                                                                                                                                                                                    |
| `LICENSE`                                                      | `LICENSE`                                                                                 | Unmodified.                                                                                                                                                                                                                                                   |

## Updating

Compare only the files listed here at a reviewed revision. Preserve attribution
and inspect any dependency or license changes before porting the affected
hunks. Update this table, `apps/chat-ui/NOTICE.scrapyard` and
`references/upstreams.yaml`. Stage the patch and use the local pre-commit
hook to exercise affected browser flows. Verify the license linked by the production
page matches the upstream file byte for byte.

Harness still owns pairing, authorization, worktrees and project execution.
The port only selects views, navigates to existing controls and selects
checkpoint files. Opening More leaves the diagnostics subscription closed.

The local More sheet also opens the session's read-only verification view. Harness supplies the work items and receipts. Browser coverage includes `desk.phone` and `mobile.shortcuts`. Switching views keeps the current draft and queued guidance editor mounted.
