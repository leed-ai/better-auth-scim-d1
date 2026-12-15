// SPDX-License-Identifier: MIT
import { createSCIMReadContext } from './hook-context.ts';
import type { SCIMHookRejection, SCIMUserValidationOperation } from './hook-types.ts';
import { createSCIMError, runSCIMApplicationCallback } from './scim-error.ts';
import type { SCIMRequestContext } from './scim-runtime.ts';
import type { SCIMUser } from './scim-user-record.ts';
import { readSCIMUserAttributes } from './user-attributes.ts';
import type { SCIMUserState } from './user-resource.ts';
import type { SCIMCanonicalUser } from './user-resource-types.ts';

/** The canonical User a decided state describes, as hooks receive it. */
export function canonicalUserFromState(state: SCIMUserState): SCIMCanonicalUser {
  return {
    ...state.attributes,
    ...(state.externalId ? { externalId: state.externalId } : {}),
    userName: state.userName,
    primaryEmail: state.primaryEmail,
    displayName: state.displayName,
    active: state.active,
  };
}

/** The canonical User a stored SCIM User describes, as hooks receive it. */
export function canonicalUserFromStored(user: SCIMUser): SCIMCanonicalUser {
  return {
    ...readSCIMUserAttributes(user),
    ...(user.externalId ? { externalId: user.externalId } : {}),
    userName: user.userName,
    primaryEmail: user.primaryEmail,
    displayName: user.displayName,
    active: user.active,
  };
}

function isRejection(value: unknown): value is SCIMHookRejection {
  return typeof value === 'object' && value !== null && 'action' in value && value.action === 'reject';
}

/**
 * Runs `identity.validateUser` on a User write before anything is written. A rejection is answered as
 * a SCIM error (400 unless the hook gives another status); a hook that throws answers a SCIM 500.
 */
export async function assertSCIMUserAccepted(
  context: SCIMRequestContext,
  input: {
    readonly operation: SCIMUserValidationOperation;
    readonly state: SCIMUserState;
    readonly current?: SCIMUser;
    readonly userId?: string;
  },
): Promise<void> {
  const identity = context.options.identity;
  if (!identity?.validateUser) return;
  const { current } = input;
  const userId = input.userId ?? current?.userId;
  const result: unknown = await runSCIMApplicationCallback(
    () =>
      identity.validateUser?.(
        {
          operation: input.operation,
          connectionId: context.connection.id,
          provisioningDomainId: context.connection.provisioningDomainId,
          ...(current ? { scimUserId: current.id, previous: canonicalUserFromStored(current) } : {}),
          ...(userId ? { userId } : {}),
          resource: canonicalUserFromState(input.state),
        },
        createSCIMReadContext(context.store),
      ),
    'SCIM user validation failed',
  );
  if (!isRejection(result)) return;
  throw createSCIMError(result.status ?? 400, {
    detail: result.detail,
    ...(result.scimType ? { scimType: result.scimType } : {}),
  });
}
