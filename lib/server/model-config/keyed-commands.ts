/**
 * The command of the Runtime contract on an owner's model settings, applied
 * once per idempotency key. The key's record and the change share one
 * transaction (`lib/persistence/runtime-commands.ts`), so every refusal throws,
 * and gives the key back: `CommandKeyReusedError`, `WorkspaceConfigConflictError`
 * when the settings changed since they were read, `ModelSettingsError`,
 * `ModelAuthorizationError` and `WorkspaceConfigInvalidError`.
 *
 * The record holds a hash of the request, never the key of a provider.
 */
import { withOwnerTransaction } from '@/lib/persistence/owner-transaction';
import {
  acceptCommandIn,
  findAcceptedCommand,
  type AcceptedCommand,
} from '@/lib/persistence/runtime-commands';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import {
  readWorkspaceModelConfig,
  saveWorkspaceModelConfigIn,
  WorkspaceConfigConflictError,
} from '@/lib/persistence/workspace-model-config';
import type { OwnerPrincipal } from '@/lib/server/identity/types';
import { checked } from '@/lib/server/sessions/commands';

import { applyModelSettingsChange, keysClearedBy, type ModelSettingsChange } from './settings';

/** An owner has one set of model settings, under this id. */
export const MODEL_SETTINGS_ID = 'model-settings';

export async function updateModelSettingsOnce(
  principal: OwnerPrincipal,
  key: string,
  { expectedSeq, change }: { expectedSeq: number; change: ModelSettingsChange },
): Promise<AcceptedCommand> {
  const { ownerId } = principal;
  const request = { expectedSeq, change };
  const command = { type: 'model-settings', action: 'update', key, request };
  // Before the transaction. Its refusals come in the transaction, after the
  // key: a repeat is not refused for the settings its first sending has changed.
  const worked = await checked(async () => {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    if (await findAcceptedCommand(pool, ownerId, command)) return null;
    const current = await readWorkspaceModelConfig(pool, ownerId);
    if ((current?.revision ?? 0) !== expectedSeq) throw new WorkspaceConfigConflictError();
    const next = await applyModelSettingsChange(current?.config ?? null, change);
    return { current, next };
  });
  return withOwnerTransaction({ source: 'request', ownerId, principal }, (tx) =>
    acceptCommandIn(tx, command, async () => {
      const result = worked();
      if (!result) throw new Error('A recorded command disappeared');
      const { current, next } = result;
      const seq = await saveWorkspaceModelConfigIn(
        tx.db,
        ownerId,
        next,
        current?.revision ?? null,
        { clearKeys: keysClearedBy(change) },
      );
      return { id: MODEL_SETTINGS_ID, seq };
    }),
  );
}
