// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { observeLive, probeLive, sample } from "../src/persistence/gateway-soak.js";

it("[gateway.pulse] detects a five-second interruption between two successful minute samples", () => {
  const ok = {
    installed: true,
    enabled: true,
    active: true,
    restart: true,
    watchdog: true,
    linger: true,
    started: true,
    ready: true,
    live: true,
    database: true,
    scheduler: true,
    model: true,
    continuous: true,
    draining: false,
    restarts: 0,
    memoryBytes: 8,
  };
  let pulse = observeLive(undefined, 0, true);
  let summary = sample(undefined, 0, 8080, 24, ok, pulse);
  for (let i = 1; i <= 60; i++) pulse = observeLive(pulse, i * 1000, i < 14 || i >= 19);
  summary = sample(summary, 60000, 8080, 24, ok, pulse);
  expect(summary).toMatchObject({
    samples: 2,
    failures: 0,
    missed: 0,
    heartbeat: {
      outages: 1,
      gaps: 0,
      latest: { detected: 14000, lastHealthy: 13000, lastUnhealthy: 18000, recovered: 19000 },
    },
  });
  for (let i = 2; i <= 1440; i++) summary = sample(summary, i * 60000, 8080, 24, ok, pulse);
  expect(summary.state).toBe("degraded");
  const failed = observeLive(pulse, 61000, false);
  const resumed = observeLive(JSON.parse(JSON.stringify(failed)), 70000, true);
  expect(resumed).toMatchObject({
    outages: 2,
    gaps: 1,
    unobservedMs: 9000,
    latest: { detected: 61000, recovered: 70000 },
  });
  expect(() => observeLive(resumed, 69000, true)).toThrow(/clock/);
});

it("[gateway.pulseloop] checks a disposable loopback listener without following redirects", async () => {
  let route = "alive";
  const server = createServer((request, response) => {
    if (request.url !== "/healthz") return response.writeHead(404).end();
    if (route === "redirect") return response.writeHead(307, { location: "/healthz" }).end();
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ status: route }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  try {
    expect(await probeLive(port)).toBe(true);
    route = "starting";
    expect(await probeLive(port)).toBe(false);
    route = "redirect";
    expect(await probeLive(port)).toBe(false);
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
  expect(await probeLive(port)).toBe(false);
});
