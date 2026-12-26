import type { SparqlRequest } from "@/sparql-engine-interface.ts";
import { ExecutionLimits } from "@/evaluator/execution-limits.ts";
import { SparqlLimitError } from "@/sparql-limit-error.ts";
// See docs/05-testing.md for the Comunica version.
/** Default SPARQL query timeout in milliseconds (matches Comunica). */
const DEFAULT_SPARQL_TIMEOUT_MS = 30_000;

/**
 * abortReasonForSignal maps an aborted signal to the request's rejection
 * error: the signal's own reason when it is an Error, else a clear abort
 * error. The timeout aborts the engine controller with the exact Comunica
 * message ("SPARQL query timed out"), so both the end-of-request race and
 * the per-boundary checks surface the same error.
 */
function abortReasonForSignal(signal: AbortSignal | undefined): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new Error("SPARQL query aborted");
}

/** requestScope shares timeouts, cancellation and budgets between execute and explain. */
export function requestScope(request: SparqlRequest) {
  // One controller composes the timeout and the caller's signal; aborting
  // it with an Error reason makes both the race and the boundary checks
  // throw the identical message. A manual timer (not AbortSignal.timeout)
  // is cleared on completion, so a fast query never leaves a pending
  // 30-second timer holding the process open.
  const controller = new AbortController();
  const limits = new ExecutionLimits({
    maxRows: request.maxRows,
    timeoutMs: request.timeoutMs,
    defaultTimeoutMs: DEFAULT_SPARQL_TIMEOUT_MS,
    signal: controller.signal,
  });
  const timeoutMs = request.timeoutMs ?? DEFAULT_SPARQL_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new SparqlLimitError("time", timeoutMs));
  }, timeoutMs);
  const callerSignal = request.signal;
  const onCallerAbort = (): void => {
    controller.abort(abortReasonForSignal(callerSignal));
  };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  const signal = controller.signal;
  // The end-of-request reject race (Comunica's shape): whichever fires
  // first — the evaluation's own error, the timeout, or the caller's
  // abort — settles the request promise.
  const abortPromise = new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(abortReasonForSignal(signal));
      return;
    }
    signal.addEventListener(
      "abort",
      () => reject(abortReasonForSignal(signal)),
      { once: true },
    );
  });
  // A request can fail before the race starts, for example on a syntax error.
  // Without a handler, Node.js then ends the process. The race still rejects.
  abortPromise.catch(() => {});
  return {
    limits,
    abortPromise,
    close() {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}
