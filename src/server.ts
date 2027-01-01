import { serve } from "@hono/node-server";
import { loadDotEnvIfPresent, parseEnv } from "./config/env";
import { createApp } from "./http/app";
import { systemClock } from "./infrastructure/clock";
import { createDatabaseClient } from "./infrastructure/db/client";
import { createSmtpEmailSender } from "./infrastructure/email/smtp-email-sender";
import { createS3ImageStore } from "./infrastructure/storage/s3-image-store";
import {
  unconfiguredEmailSender,
  unconfiguredImageStore,
} from "./infrastructure/unconfigured-adapters";

function startServer(): void {
  loadDotEnvIfPresent();

  const envResult = parseEnv(process.env);
  if (!envResult.ok) {
    console.error("Invalid environment configuration:", envResult.error.issues.join("; "));
    process.exitCode = 1;
    return;
  }

  const db = createDatabaseClient({
    connectionString: envResult.value.databaseUrl,
    onPoolError: (error) => {
      console.error("Idle PostgreSQL client error:", error);
    },
  });
  const emailSender =
    envResult.value.smtp !== undefined
      ? createSmtpEmailSender(envResult.value.smtp)
      : unconfiguredEmailSender;
  const s3ImageStore =
    envResult.value.s3 !== undefined ? createS3ImageStore(envResult.value.s3) : undefined;
  const imageStore = s3ImageStore ?? unconfiguredImageStore;

  const app = createApp({
    db,
    clock: systemClock,
    emailSender,
    imageStore,
    appBaseUrl: envResult.value.appBaseUrl,
  });

  const server = serve(
    {
      fetch: app.fetch,
      port: envResult.value.port,
    },
    (info) => {
      console.log(`Alaala server listening on http://localhost:${String(info.port)}`);
    },
  );

  const shutdown = (signal: string): void => {
    console.log(`Received ${signal}, shutting down...`);
    server.close(() => {
      s3ImageStore?.close();
      void db.close().then(() => {
        process.exit(0);
      });
    });
  };

  process.on("SIGINT", () => {
    shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    shutdown("SIGTERM");
  });
}

startServer();
