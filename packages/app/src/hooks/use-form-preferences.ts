import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalQuery } from "@/data/query";
import {
  DEFAULT_FORM_PREFERENCES,
  mergeProviderPreferences,
  type FormPreferences,
  type ProviderPreferences,
} from "@/create-agent-preferences/preferences";
import {
  createAgentPreferencesService,
  type FormPreferenceUpdate,
} from "@/create-agent-preferences/service";

const FORM_PREFERENCES_QUERY_KEY = ["form-preferences"];

export type { FormPreferences, ProviderPreferences };

export { mergeProviderPreferences };

async function loadFormPreferences(): Promise<FormPreferences> {
  return createAgentPreferencesService.load();
}

export interface UseFormPreferencesReturn {
  preferences: FormPreferences;
  isLoading: boolean;
  updatePreferences: (updates: FormPreferenceUpdate) => Promise<FormPreferences>;
}

export function useFormPreferences(transient = false): UseFormPreferencesReturn {
  const queryClient = useQueryClient();
  const { data, isPending } = useLocalQuery({
    queryKey: FORM_PREFERENCES_QUERY_KEY,
    queryFn: loadFormPreferences,
    dataShape: "value",
    staleTimeMs: "untilInvalidated",
    refetchOnMount: false,
    gcTime: Infinity,
  });

  const preferences = data ?? DEFAULT_FORM_PREFERENCES;

  const updatePreferences = useCallback(
    async (updates: FormPreferenceUpdate) => {
      if (transient) return DEFAULT_FORM_PREFERENCES;
      const next = await createAgentPreferencesService.update(updates);
      queryClient.setQueryData<FormPreferences>(FORM_PREFERENCES_QUERY_KEY, next);
      return next;
    },
    [queryClient, transient],
  );

  return {
    preferences: transient ? DEFAULT_FORM_PREFERENCES : preferences,
    isLoading: isPending,
    updatePreferences,
  };
}
