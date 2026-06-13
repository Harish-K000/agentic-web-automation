/** Shared types for the Gmail verification layer. */

export interface EmailVerificationHints {
  company?: string;
  jobTitle?: string;
  platform?: string;
  applicationUrl?: string;
  expectedSenderDomain?: string;
  sessionStart: Date;
}

export interface EmailVerificationResult {
  status: "selected" | "blocked";
  code?: string;
  link?: string;
  kind?: "code" | "link";
  blocker?: { errorCode: string; message: string };
}

export type EmailVerifier = (hints: EmailVerificationHints) => Promise<EmailVerificationResult>;
