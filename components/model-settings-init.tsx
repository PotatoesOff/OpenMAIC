'use client';

import { useEffect } from 'react';

import { modelSettingsClient } from '@/lib/model-settings/client';
import { followModelSettings } from '@/lib/model-settings/follow';

/** Keeps the page's model settings current. Renders nothing. */
export function ModelSettingsInit() {
  useEffect(() => followModelSettings(modelSettingsClient), []);
  return null;
}
