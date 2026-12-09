#!/usr/bin/env node
import { loadSettings } from "./config.js";
import { createApp } from "./http/app.js";

const settings = loadSettings();
const app = createApp(settings);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().finally(() => {
      process.exitCode = 0;
    });
  });
}

try {
  await app.listen({ host: settings.host, port: settings.port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
