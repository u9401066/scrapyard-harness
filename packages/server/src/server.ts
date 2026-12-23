#!/usr/bin/env node
import { loadSettings } from "./config.js";
import { createApp } from "./http/app.js";
import { requireNativeInference } from "./local-network.js";
import { systemdWatchdog } from "./persistence/gateway-health.js";

const settings = loadSettings();
requireNativeInference();
const app = createApp(settings);

let stopWatchdog: () => void = () => {};
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (closing) return;
    closing = true;
    stopWatchdog();
    void app.gateway.drain();
    void app.close().catch(() => {
      app.log.error("Gateway shutdown failed");
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: settings.host, port: settings.port });
  if (!closing)
    stopWatchdog = systemdWatchdog(app.gateway, () =>
      app.log.error("Gateway watchdog notification failed"),
    );
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
