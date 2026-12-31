import { createTransport } from "nodemailer";
import type { EmailMessage, EmailSender, EmailSendError } from "../../application/ports";
import { err, ok, type Result } from "../../shared/result";

export type SmtpEmailSenderConfig = {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly secure?: boolean;
  readonly user?: string;
  readonly pass?: string;
};

export function createSmtpEmailSender(config: SmtpEmailSenderConfig): EmailSender {
  const transporter = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure ?? false,
    ...(config.user !== undefined && config.pass !== undefined
      ? {
          auth: {
            user: config.user,
            pass: config.pass,
          },
        }
      : {}),
  });

  return {
    async send(message: EmailMessage): Promise<Result<void, EmailSendError>> {
      try {
        await transporter.sendMail({
          from: config.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html !== undefined ? { html: message.html } : {}),
        });
        return ok(undefined);
      } catch (cause) {
        const errorMessage = cause instanceof Error ? cause.message : "Unknown SMTP error";
        return err({
          kind: "EMAIL_DELIVERY_FAILED",
          message: errorMessage,
        });
      }
    },
  };
}
