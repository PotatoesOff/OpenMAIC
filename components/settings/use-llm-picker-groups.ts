'use client';

// Builds the groups of language models for the course model settings and for the
// picker in the home toolbar: the language services this workspace can use, in
// the order the settings list them. Services and models come from the server's
// view of the model settings; the browser stores no provider.

import { useMemo } from 'react';
import type { ModelSettingsView } from '@/lib/model-settings/client';
import { providerLabel, providersFor } from '@/lib/model-settings/edit';
import type { ModelPickerGroup } from './model-picker';
import { logoInverts, providerLogo } from './service-display';

/** The language model groups of a model settings view: one per provider that serves chat. */
export function llmPickerGroups(
  view: ModelSettingsView | null,
  providers = view ? providersFor(view, 'chat') : [],
): ModelPickerGroup[] {
  if (!view) return [];
  return providers.map((provider) => ({
    id: provider.id,
    name: providerLabel(view, provider.id),
    // As Model Services shows it; a custom endpoint gets the generic icon.
    icon: providerLogo(view, provider.id, 'chat') ?? null,
    invertIcon: logoInverts(view, provider.id, 'chat'),
    models: (provider.capabilities.chat?.models ?? []).map((model) => ({
      id: model.id,
      name: model.name,
      thinking: model.capabilities?.thinking,
    })),
  }));
}

/** The providers a chat picker offers: every one that serves chat. */
export function useChatPickerProviders(view: ModelSettingsView | null) {
  return useMemo(() => (view ? providersFor(view, 'chat') : []), [view]);
}

export function useLLMPickerGroups(view: ModelSettingsView | null): ModelPickerGroup[] {
  const providers = useChatPickerProviders(view);
  return useMemo(() => llmPickerGroups(view, providers), [view, providers]);
}
