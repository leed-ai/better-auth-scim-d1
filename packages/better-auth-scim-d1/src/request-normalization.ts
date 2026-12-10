// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/index.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import type { Status } from 'better-auth';
import { createAuthMiddleware, isAPIError } from 'better-auth/api';
import { statusCodes } from 'better-call';

import { normalizeSCIMUserEntraCompatibilityRequestBody } from './active-normalization.ts';
import {
  canonicalizeSCIMPatchRequestBody,
  canonicalizeSCIMResourceAttributeNames,
} from './attribute-names.ts';
import type { SCIMOptions } from './configuration.ts';
import { canonicalizeSCIMGroupPatchValue } from './group-patch-values.ts';
import { normalizeMicrosoftEntraGroupSchema } from './group-schemas.ts';
import { stripSCIMResourceNullAttributes } from './null-attributes.ts';
import { createSCIMError } from './scim-error.ts';
import { SCIM_MEDIA_TYPE } from './scim-metadata.ts';
import { canonicalizeSCIMUserPatchValue } from './user-patch-paths.ts';

const SCIM_RESPONSE_MARKER = 'x-better-auth-scim-response';
const SCIM_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSCIMErrorBody(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.schemas) && value.schemas.includes(SCIM_ERROR_SCHEMA);
}

interface APIErrorLike {
  body: unknown;
  message: string;
  status: keyof typeof statusCodes | Status;
  statusCode: number;
}

function isAPIErrorLike(value: unknown): value is APIErrorLike {
  const isStatus =
    isRecord(value) &&
    ((typeof value.status === 'string' && value.status in statusCodes) ||
      (typeof value.status === 'number' && Object.values(statusCodes).includes(value.status)));
  return (
    isStatus && typeof value.statusCode === 'number' && typeof value.message === 'string' && 'body' in value
  );
}
function createSCIMErrorResponse(
  status: 'BAD_REQUEST' | 'UNSUPPORTED_MEDIA_TYPE' | 'NOT_IMPLEMENTED',
  detail: string,
  scimType?: 'invalidSyntax' | 'invalidValue',
) {
  const error = createSCIMError(status, {
    detail,
    ...(scimType ? { scimType } : {}),
  });
  return new Response(JSON.stringify(error.body), {
    status: error.statusCode,
    headers: { 'content-type': SCIM_MEDIA_TYPE },
  });
}

/**
 * Normalizes an incoming SCIM request before routing: DELETE bodies are dropped, the media type and
 * JSON are checked, attribute names are canonicalized, null attributes stripped, and Microsoft Entra
 * and Okta request shapes rewritten to the canonical ones.
 */
export async function normalizeSCIMRequest(
  request: Request,
  options: SCIMOptions,
): Promise<{ request: Request } | { response: Response } | undefined> {
  const path = new URL(request.url).pathname;
  if (!path.includes('/scim/v2/')) return undefined;
  if (request.method === 'DELETE') {
    return {
      request: new Request(request.url, {
        method: 'DELETE',
        headers: request.headers,
        signal: request.signal,
      }),
    };
  }
  if (!['POST', 'PUT', 'PATCH'].includes(request.method)) return undefined;

  const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json' && mediaType !== SCIM_MEDIA_TYPE) {
    return {
      response: createSCIMErrorResponse(
        'UNSUPPORTED_MEDIA_TYPE',
        'SCIM requests must use application/scim+json or application/json',
      ),
    };
  }
  let body: unknown;
  try {
    body = JSON.parse(await request.clone().text());
  } catch {
    return {
      response: createSCIMErrorResponse(
        'BAD_REQUEST',
        'SCIM request body must contain valid JSON',
        'invalidSyntax',
      ),
    };
  }
  const isUserMutation =
    /\/scim\/v2\/Users(?:\/[^/]+)?$/.test(path) &&
    ((request.method === 'POST' && path.endsWith('/Users')) ||
      (['PUT', 'PATCH'].includes(request.method) && !path.endsWith('/Users')));
  const isGroupCreate = request.method === 'POST' && path.endsWith('/scim/v2/Groups');
  const isGroupMutation =
    /\/scim\/v2\/Groups(?:\/[^/]+)?$/.test(path) &&
    (isGroupCreate || (['PUT', 'PATCH'].includes(request.method) && !path.endsWith('/Groups')));
  let normalizedBody = body;
  if (isUserMutation || isGroupMutation) {
    try {
      normalizedBody =
        request.method === 'PATCH'
          ? canonicalizeSCIMPatchRequestBody(
              body,
              isUserMutation ? canonicalizeSCIMUserPatchValue : canonicalizeSCIMGroupPatchValue,
            )
          : stripSCIMResourceNullAttributes(
              canonicalizeSCIMResourceAttributeNames(isUserMutation ? 'User' : 'Group', body),
            );
    } catch (error) {
      if (!isAPIError(error)) throw error;
      return {
        response: createSCIMErrorResponse('BAD_REQUEST', error.message, 'invalidSyntax'),
      };
    }
  }
  if (isGroupMutation) {
    const groupNormalization = normalizeMicrosoftEntraGroupSchema(
      normalizedBody,
      isGroupCreate && options.compatibility?.microsoftEntra?.acceptLegacyGroupSchema === true,
    );
    if (!groupNormalization.ok) {
      return {
        response: createSCIMErrorResponse('BAD_REQUEST', groupNormalization.detail, 'invalidValue'),
      };
    }
    normalizedBody = groupNormalization.body;
  }
  if (isUserMutation) {
    normalizedBody = normalizeSCIMUserEntraCompatibilityRequestBody(request.method, normalizedBody);
  }
  if (normalizedBody === body) return undefined;
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  return {
    request: new Request(request.url, {
      method: request.method,
      headers,
      body: JSON.stringify(normalizedBody),
      signal: request.signal,
    }),
  };
}

/** Restores the SCIM media type on responses the plugin's endpoints produced. */
export async function restoreSCIMResponse(response: Response): Promise<{ response: Response } | undefined> {
  if (response.headers.get(SCIM_RESPONSE_MARKER) !== '1') return undefined;
  const headers = new Headers(response.headers);
  headers.delete(SCIM_RESPONSE_MARKER);
  headers.set('content-type', SCIM_MEDIA_TYPE);
  return {
    response: new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
  };
}

/**
 * The after-hook for SCIM routes: marks the response for {@link restoreSCIMResponse} and turns any
 * Better Auth error (validation, missing route parameters) into a SCIM error body.
 */
export const scimErrorAfterHook = {
  matcher: (context: { path?: string }) => context.path?.startsWith('/scim/v2') === true,
  handler: createAuthMiddleware(async (ctx) => {
    ctx.setHeader(SCIM_RESPONSE_MARKER, '1');
    const returned: unknown = ctx.context.returned;
    if (!isAPIErrorLike(returned) || isSCIMErrorBody(returned.body)) {
      return undefined;
    }
    const body: unknown = returned.body;
    const detail = isRecord(body) && typeof body.message === 'string' ? body.message : returned.message;
    const validationError = returned.statusCode === 400 && isRecord(body) && body.code === 'VALIDATION_ERROR';
    throw createSCIMError(returned.status, {
      detail,
      ...(validationError ? { scimType: 'invalidValue' as const } : {}),
    });
  }),
};
