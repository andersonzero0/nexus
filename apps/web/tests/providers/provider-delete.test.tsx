// @vitest-environment jsdom
import type { ProviderCredential } from "@nexus/contracts";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/** The list refetch that follows a delete removes the row; the row's own delete callback must still reach the page. */
let removeRow: () => void = () => undefined;
vi.mock("../../src/features/providers/api", () => ({
  useVerifyProvider: () => ({}),
  useProviderModels: () => ({ data: [], isPending: false, isError: false, error: null, refetch: vi.fn() }),
  useRefreshModels: () => ({}), useSetModelPricing: () => ({}), useSetModelVision: () => ({}), useCreateProvider: () => ({}), useUpdateProvider: () => ({}),
  useDeleteProvider: () =>
    useMutation({
      mutationFn: () => Promise.resolve({ affectedAgents: [] }),
      onSuccess: async () => {
        act(() => { removeRow(); }); await Promise.resolve(); // the invalidated list comes back without this provider; the refetch is awaited, so the row is unmounted by now
      },
    }),
}));

import { ProviderRow } from "../../src/features/providers/provider-forms";

const provider = { id: "p1", label: "Local", kind: "scripted", secretHint: "", baseUrl: null, sendsDataExternally: false, status: "verified" } as unknown as ProviderCredential;

function Page({ onDeleted }: { onDeleted: (label: string) => void }) {
  const [rows, setRows] = useState([provider]);
  removeRow = () => { setRows([]); };
  return <ul>{rows.map((p) => <ProviderRow key={p.id} provider={p} onDeleted={(_r, label) => { onDeleted(label); }} />)}</ul>;
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

describe("deleting a provider", () => {
  it("tells the page even when the list refetch removes the row first", async () => {
    const onDeleted = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><Page onDeleted={onDeleted} /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete credential" }));
    await waitFor(() => { expect(onDeleted).toHaveBeenCalledWith("Local"); });
  });
});
