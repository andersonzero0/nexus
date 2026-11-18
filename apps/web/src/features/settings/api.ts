import { UserSettingsSchema, type UserSettingsPatch } from "@nexus/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../../app/providers";

/** Same key as the monitor's quality hook: one cached copy of the settings. */
export const SETTINGS_KEY = ["settings"] as const;

export function useSettings() {
  const api = useApi();
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.get("/settings", { schema: UserSettingsSchema }) });
}

export function useSaveSettings() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UserSettingsPatch) => api.patch("/settings", patch, { schema: UserSettingsSchema }),
    onSuccess: (next) => { qc.setQueryData(SETTINGS_KEY, next); },
  });
}
