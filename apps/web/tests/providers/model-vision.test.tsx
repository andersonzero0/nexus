// @vitest-environment jsdom
import type { ModelCatalogEntry, ProviderCredential } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const entry = (over: Partial<ModelCatalogEntry>): ModelCatalogEntry => ({
  id: "m1", providerCredentialId: "p1", modelId: "qwen2.5-vl-7b", displayName: "qwen2.5-vl-7b", available: true, contextWindow: null, maxOutputTokens: null,
  priceInputPerMTok: null, priceOutputPerMTok: null, priceCacheReadPerMTok: null, priceSource: "none", supportsVision: true, visionSource: "detected", refreshedAt: "2026-11-23T10:00:00.000Z", ...over,
});
const models = { data: [entry({})], error: null, isPending: false, isError: false, refetch: vi.fn() };
const setVision = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
vi.mock("../../src/features/providers/api", () => ({
  useProviderModels: () => models,
  useRefreshModels: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useSetModelPricing: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useSetModelVision: () => setVision,
  useCreateProvider: () => ({}), useDeleteProvider: () => ({}), useUpdateProvider: () => ({}), useVerifyProvider: () => ({}),
}));

import { ModelList } from "../../src/features/providers/provider-forms";

const provider = { id: "p1", label: "Local" } as ProviderCredential;
afterEach(cleanup);
beforeEach(() => { setVision.mutate.mockReset(); models.data = [entry({})]; });

describe("model vision control", () => {
  it("shows whether the model sees images, and that a detected value is a guess", () => {
    render(<ModelList provider={provider} />);
    const box = screen.getByRole("checkbox", { name: /Sees images/ });
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/guessed from the name/i)).toBeTruthy();
  });

  it("toggling it asks the server to set the owner's choice", () => {
    render(<ModelList provider={provider} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Sees images/ }));
    expect(setVision.mutate).toHaveBeenCalledWith({ providerId: "p1", modelId: "qwen2.5-vl-7b", body: { supportsVision: false } });
  });

  it("an owner's choice is not called a guess", () => {
    models.data = [entry({ supportsVision: false, visionSource: "owner" })];
    render(<ModelList provider={provider} />);
    expect((screen.getByRole("checkbox", { name: /Sees images/ }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText(/guessed from the name/i)).toBeNull();
  });
});
