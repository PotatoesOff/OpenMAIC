'use client';

import { useEffect, useRef } from 'react';
import { Box, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/hooks/use-i18n';
import { MONO_LOGO_PROVIDERS } from '@/lib/ai/providers';

export interface ProviderListItem {
  id: string;
  name: string;
  icon?: string;
  /** The registry entry, for the logo's dark-mode treatment. */
  registryId: string;
  configured: boolean;
}

interface ProviderListProps {
  providers: ProviderListItem[];
  selectedProviderId: string;
  onSelect: (providerId: string) => void;
  onAddProvider?: () => void;
}

// 「模型服务」分区内的服务列表：样式对齐原型
// model-services-panel（头像 + 名称 + 配置状态点，选中为描边卡片）。
export function ProviderList({
  providers,
  selectedProviderId,
  onSelect,
  onAddProvider,
}: ProviderListProps) {
  const { t } = useI18n();
  // The panel beside the list shows the selected service, which by default is
  // the one in use and can sit far down a long list: bring its row into view
  // whenever the selection changes, so the highlighted row and the panel agree.
  const selectedRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedProviderId]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex-1 space-y-1 overflow-y-auto p-1">
        {providers.map((provider) => {
          const configured = provider.configured;
          const active = selectedProviderId === provider.id;
          return (
            <div key={provider.id} className="relative">
              <button
                ref={active ? selectedRef : undefined}
                onClick={() => onSelect(provider.id)}
                aria-pressed={active}
                className={cn(
                  'group flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors',
                  active
                    ? 'bg-background shadow-sm ring-1 ring-primary/60'
                    : 'hover:bg-background/60',
                )}
              >
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full transition-colors',
                    active ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {provider.icon ? (
                    <img
                      src={provider.icon}
                      alt={provider.name}
                      className={cn(
                        'size-4 object-contain',
                        MONO_LOGO_PROVIDERS.has(provider.registryId) && 'dark:invert',
                      )}
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <Box className="size-3.5" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block truncate text-xs leading-tight',
                      active ? 'font-medium text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {provider.name}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                    <span
                      className={cn(
                        'size-1 rounded-full',
                        configured ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                      )}
                    />
                    {configured
                      ? t('settings.modelServices.configured')
                      : t('settings.modelServices.notConfigured')}
                  </span>
                </span>
              </button>
            </div>
          );
        })}

        {/* Add Provider（列表尾部的幽灵行） */}
        {onAddProvider && (
          <button
            onClick={onAddProvider}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground/70 transition-colors hover:bg-background/60 hover:text-foreground"
          >
            <Plus className="size-3.5" />
            {t('settings.addProviderButton')}
          </button>
        )}
      </div>
    </div>
  );
}
