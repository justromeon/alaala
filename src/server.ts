import { serve } from "@hono/node-server";
import type { EmailSender } from "./application/ports";
import { startReminderWorkerLoop, type ReminderWorkerLoop } from "./application/reminder-worker";
import { loadDotEnvIfPresent, parseEnv, type AppEnv } from "./config/env";
import { createApp } from "./http/app";
import { systemClock } from "./infrastructure/clock";
import { createDatabaseClient, type DatabaseClient } from "./infrastructure/db/client";
import { createSmtpEmailSender } from "./infrastructure/email/smtp-email-sender";
import { createS3ImageStore } from "./infrastructure/storage/s3-image-store";
import {
  unconfiguredEmailSender,
  unconfiguredImageStore,
} from "./infrastructure/unconfigured-adapters";
import { secondsToMilliseconds } from "./shared/time";

function maybeStartInProcessReminderWorker(
  env: AppEnv,
  db: DatabaseClient,
  emailSender: EmailSender,
): ReminderWorkerLoop | undefined {
  switch (env.reminderWorker.kind) {
    case "disabled":
      return undefined;
    case "in_process":
      console.log(
        `In-process reminder worker enabled (poll interval: ${String(env.reminderWorker.pollIntervalSeconds)}s)`,
      );
      return startReminderWorkerLoop({
        db,
        clock: systemClock,
        emailSender,
        appBaseUrl: env.appBaseUrl,
        rsvpSigningSecret: env.reminderWorker.rsvpSigningSecret,
        pollIntervalMs: secondsToMilliseconds(env.reminderWorker.pollIntervalSeconds),
        onTickComplete: (summary) => {
          if (summary.dueOccasions > 0 || summary.failed > 0) {
            console.log(
              `In-process reminder tick at ${summary.evaluatedAt}: due=${String(summary.dueOccasions)} sent=${String(summary.sent)} failed=${String(summary.failed)}`,
            );
          }
        },
        onTickError: (error) => {
          console.error("In-process reminder worker tick failed:", error);
        },
      });
  }
}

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
    ...(envResult.value.rsvpSigningSecret !== undefined
      ? { rsvpSigningSecret: envResult.value.rsvpSigningSecret }
      : {}),
  });

  const reminderLoop = maybeStartInProcessReminderWorker(envResult.value, db, emailSender);

  const server = serve(
    {
      fetch: app.fetch,
      port: envResult.value.port,
    },
    (info) => {
      console.log(`Alaala server listening on http://localhost:${String(info.port)}`);
    },
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down...`);

    const stopLoop = reminderLoop?.stop() ?? Promise.resolve();
    const closeServer = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });

    void Promise.all([closeServer, stopLoop])
      .then(() => {
        s3ImageStore?.close();
        return db.close();
      })
      .then(() => {
        process.exit(0);
      })
      .catch((error: unknown) => {
        console.error("Error during server shutdown:", error);
        process.exit(1);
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
