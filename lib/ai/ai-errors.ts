/** Messages here are shown to students; admin detail goes to the server log. */

export class AiConfigurationError extends Error {
  constructor(
    message = "The AI assistant isn't available right now. Please contact support.",
  ) {
    super(message);
    this.name = "AiConfigurationError";
  }
}

export class AiProviderError extends Error {
  constructor(
    message = "The AI service is temporarily unavailable. Please try again.",
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

/** Every model is at its limit; `resetAt` is when the first one frees up. */
export class AiBusyError extends Error {
  readonly resetAt: number;
  constructor(message: string, resetAt: number) {
    super(message);
    this.name = "AiBusyError";
    this.resetAt = resetAt;
  }
}
