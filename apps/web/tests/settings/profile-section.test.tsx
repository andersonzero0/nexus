// @vitest-environment jsdom
import type { OwnerProfile, UserSettings } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";

const save = { mutate: vi.fn(), isPending: false, isError: false, isSuccess: false, error: null as unknown };
const settings = { data: undefined as UserSettings | undefined, isPending: false, isError: false };

vi.mock("../../src/features/settings/api", () => ({
  useSettings: () => settings,
  useSaveSettings: () => save,
}));

import { buildProfilePatch, draftOf, ProfileSection, validateProfileDraft } from "../../src/features/settings/profile-section";

afterEach(cleanup);
beforeEach(() => {
  save.mutate.mockReset();
  save.isError = false;
  save.isSuccess = false;
  save.error = null;
  settings.isPending = false;
  settings.isError = false;
});

const empty: OwnerProfile = { addressAs: null, language: null, timezone: null, units: null };
const withData = (profile: OwnerProfile, effective = "America/Fortaleza"): void => {
  settings.data = { profile, profileTimezoneEffective: effective } as UserSettings;
};

describe("profile patch building", () => {
  it("sends only what changed; empty text clears with null", () => {
    const initial: OwnerProfile = { addressAs: "Ana", language: "English", timezone: "UTC", units: "metric" };
    expect(buildProfilePatch(initial, draftOf(initial))).toEqual({});
    expect(buildProfilePatch(initial, { ...draftOf(initial), addressAs: "  Bia ", language: "" })).toEqual({ addressAs: "Bia", language: null });
    expect(buildProfilePatch(empty, { addressAs: "", language: "", timezone: "", units: "imperial" })).toEqual({ units: "imperial" });
  });
  it("validates length and the IANA zone like the contract", () => {
    expect(validateProfileDraft({ addressAs: "a".repeat(81), language: "l".repeat(41), timezone: "Mars/Base", units: null })).toEqual({
      addressAs: expect.any(String) as string, language: expect.any(String) as string, timezone: expect.any(String) as string,
    });
    expect(validateProfileDraft({ addressAs: "Ana", language: "pt", timezone: "America/Sao_Paulo", units: null })).toEqual({});
  });
});

describe("profile section", () => {
  it("shows the fields, the effective zone and saves a patch of the changed fields", () => {
    withData(empty);
    render(<ProfileSection />);
    expect(screen.getByText(/this computer's zone \(America\/Fortaleza\)/)).toBeTruthy();
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" });
    expect(submit.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Address me as"), { target: { value: "Ana" } });
    fireEvent.click(screen.getByLabelText(/Metric/));
    fireEvent.submit(screen.getByRole("form", { name: "Your profile" }));
    expect(save.mutate).toHaveBeenCalledWith({ profile: { addressAs: "Ana", units: "metric" } });
  });

  it("an invalid time zone shows a message and blocks saving", () => {
    withData(empty);
    render(<ProfileSection />);
    fireEvent.change(screen.getByLabelText("Time zone"), { target: { value: "Mars/Base" } });
    expect(screen.getByRole("alert").textContent).toMatch(/IANA time zone/);
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" })).disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Your profile" }));
    expect(save.mutate).not.toHaveBeenCalled();
  });

  it("shows the server's message for a field", () => {
    withData(empty);
    save.isError = true;
    save.error = new ApiError({ status: 400, code: "VALIDATION_FAILED", message: "bad", issues: [{ path: ["profile", "timezone"], message: "server says no" }] });
    render(<ProfileSection />);
    expect(screen.getByText("server says no")).toBeTruthy();
  });

  it("clear buttons empty a field and are disabled when it is already empty", () => {
    withData({ addressAs: "Ana", language: null, timezone: null, units: "metric" });
    render(<ProfileSection />);
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Clear language" })).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Clear address" }));
    expect((screen.getByLabelText<HTMLInputElement>("Address me as")).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Clear units" }));
    fireEvent.submit(screen.getByRole("form", { name: "Your profile" }));
    expect(save.mutate).toHaveBeenCalledWith({ profile: { addressAs: null, units: null } });
  });

  it("explicit loading, error and saved states", () => {
    settings.isPending = true;
    const { unmount } = render(<ProfileSection />);
    expect(screen.getByText("Loading your profile…")).toBeTruthy();
    unmount();
    settings.isPending = false;
    withData(empty);
    save.isSuccess = true;
    render(<ProfileSection />);
    expect(screen.getByText("Profile saved")).toBeTruthy();
  });
});
