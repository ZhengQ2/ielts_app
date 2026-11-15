import { ParseError } from './parse.ts';

export type SourcePageDisposition = 'removed' | 'retryable' | 'failed';

export interface SourcePageFailure {
  slug: string;
  error: string;
  disposition: SourcePageDisposition;
}

/** Stop spending the run on a persistent source quota. Already-started requests
 * may finish, but queued pages keep their previous records until the next run.
 * fetchText has already exhausted its bounded retries before recording a 429.
 */
export class SourcePageRateLimitGuard {
  private consecutiveFailures = 0;
  private halted = false;

  get paused(): boolean {
    return this.halted;
  }

  assertCanFetch(slug: string): void {
    if (this.halted) {
      throw Object.assign(
        new Error(`HTTP 429: source rate limit persists; ${slug} deferred until the next run`),
        { status: 429 },
      );
    }
  }

  recordSuccess(): void {
    // An in-flight success must not reopen the queue after it was paused.
    if (!this.halted) this.consecutiveFailures = 0;
  }

  recordFailure(error: unknown): void {
    if ((error as { status?: number } | undefined)?.status === 429) {
      if (++this.consecutiveFailures >= 3) this.halted = true;
    }
  }
}

/**
 * Distinguish confirmed source removal from an inconclusive crawl failure.
 * HTTP 410 is an explicit permanent-removal signal. A 404 conflicts with the
 * current sitemap/listing that supplied the slug and remains unresolved until
 * later discovery sources corroborate its disappearance.
 */
export function classifySourcePageFailure(
  slug: string,
  error: unknown,
): SourcePageFailure {
  const parseFailure = error instanceof ParseError;
  const status = (error as { status?: number } | undefined)?.status;
  const message = error instanceof Error ? error.message : String(error);

  if (status === 410) {
    return { slug, error: message, disposition: 'removed' };
  }

  const retryable =
    !parseFailure &&
    (status === undefined ||
      status === 408 ||
      status === 425 ||
      status === 404 ||
      status === 429 ||
      status >= 500);

  return {
    slug,
    error: parseFailure ? `parse: ${message}` : message,
    disposition: retryable ? 'retryable' : 'failed',
  };
}
