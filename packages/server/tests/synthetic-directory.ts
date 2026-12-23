// SPDX-License-Identifier: Apache-2.0
// These older fixtures script and count model POSTs only. Supply a synthetic
// native GET reply to the real per-call validator, scoped to importing tests.
// The transport, arena and deployment suites exercise the full wire protocol.
import { vi } from "vitest";

vi.mock(import("../src/model/inference-catalog.js"), async (load) => {
  const catalog = await load();
  const requestCatalog: typeof catalog.requestCatalog = (url, model, init, _send, route) =>
    catalog.requestCatalog(
      url,
      model,
      init,
      async () => Response.json({ data: [{ id: model }] }),
      route,
    );
  return { ...catalog, requestCatalog };
});
