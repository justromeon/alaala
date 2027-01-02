import {
  runReminderTick,
  startReminderWorkerLoop,
  type ReminderTickSummary,
} from "./application/reminder-worker";
import { loadDotEnvIfPresent, parseWorkerEnv } from "./config/env";
import { systemClock } from "./infrastructure/clock";
import { createDatabaseClient } from "./infrastructure/db/client";
import { createSmtpEmailSender } from "./infrastructure/email/smtp-email-sender";
import { secondsToMilliseconds } from "./shared/time";

function formatTickSummary(summary: ReminderTickSummary): string {
  return `Reminder tick at ${summary.evaluatedAt}: checked=${String(summary.activeOccasionsChecked)} due=${String(summary.dueOccasions)} sent=${String(summary.sent)} failed=${String(summary.failed)} skipped=${String(summary.skippedAlreadyDispatched)}`;
}

async function runStandaloneWorker(): Promise<void> {
  loadDotEnvIfPresent();

  const envResult = parseWorkerEnv(process.env);
  if (!envResult.ok) {
    console.error("Invalid reminder worker configuration:", envResult.error.issues.join("; "));
    process.exitCode = 1;
    return;
  }

  const env = envResult.value;
  const db = createDatabaseClient({
    connectionString: env.databaseUrl,
    onPoolError: (error) => {
      console.error("Idle PostgreSQL client error:", error);
    },
  });
  const emailSender = createSmtpEmailSender(env.smtp);

  const deps = {
    db,
    clock: systemClock,
    emailSender,
    appBaseUrl: env.appBaseUrl,
    rsvpSigningSecret: env.rsvpSigningSecret,
  };

  if (process.argv.includes("--once")) {
    try {
      const summary = await runReminderTick(deps);
      console.log(formatTickSummary(summary));
    } finally {
      await db.close();
    }
    return;
  }

  console.log(
    `Alaala reminder worker started (poll interval: ${String(env.pollIntervalSeconds)}s)`,
  );

  const loop = startReminderWorkerLoop({
    ...deps,
    pollIntervalMs: secondsToMilliseconds(env.pollIntervalSeconds),
    onTickComplete: (summary) => {
      if (summary.dueOccasions > 0 || summary.failed > 0) {
        console.log(formatTickSummary(summary));
      }
    },
    onTickError: (error) => {
      console.error("Reminder worker tick failed:", error);
    },
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.log(`Received ${signal}, stopping reminder worker...`);
    void loop
      .stop()
      .then(() => db.close())
      .then(() => {
        process.exit(0);
      })
      .catch((error: unknown) => {
        console.error("Error during reminder worker shutdown:", error);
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

void runStandaloneWorker().catch((error: unknown) => {
  console.error("Fatal reminder worker error:", error);
  process.exitCode = 1;
});
