import { Button } from "@heroui/react";
import { ApiError } from "../../shared/api/client";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useModelCapture } from "./api";
import { fmtCost } from "./format";

const pretty = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** Request and response of one model call (FR-054), redacted by the server. A 404 is explained, not shown as a failure. */
export function ModelCallDialog({ executionId, stepId, stepNumber, onClose }: { executionId: string; stepId: string | null; stepNumber: number; onClose: () => void }) {
  const capture = useModelCapture(executionId, stepId);
  const gone = capture.error instanceof ApiError && capture.error.status === 404;
  return (
    <Dialog open={stepId !== null} title={`Model call · step ${String(stepNumber)}`} onClose={onClose} wide>
      {capture.isPending && stepId !== null ? <LoadingState label="Loading the model call…" /> : null}
      {gone ? (
        <p role="status" data-testid="capture-gone">
          This model call is not stored. Capturing was switched off when the step ran, or its retention period has passed. Change this under Settings → Data retention.
        </p>
      ) : null}
      {capture.isError && !gone ? <ErrorState error={capture.error} onRetry={() => void capture.refetch()} /> : null}
      {capture.isSuccess ? (
        <div className="flex flex-col gap-3" data-testid="model-call">
          <p className="text-sm text-[var(--nx-ink-2)]">
            {String(capture.data.usage.inputTokens)} input · {String(capture.data.usage.outputTokens)} output tokens · {fmtCost(capture.data.estCostUsd)}. Secrets are replaced with [REDACTED].
          </p>
          <section aria-label="Request">
            <h3 className="mb-1 font-semibold">Request</h3>
            <pre className="nx-pre max-h-64 overflow-auto p-3 text-xs" tabIndex={0}>{pretty(capture.data.request)}</pre>
          </section>
          <section aria-label="Response">
            <h3 className="mb-1 font-semibold">Response</h3>
            <pre className="nx-pre max-h-64 overflow-auto p-3 text-xs" tabIndex={0}>{pretty(capture.data.response)}</pre>
          </section>
        </div>
      ) : null}
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onPress={onClose}>Close</Button>
      </div>
    </Dialog>
  );
}
