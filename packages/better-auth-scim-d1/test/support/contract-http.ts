// SPDX-License-Identifier: MIT
import { expect } from 'vite-plus/test';

export const CONTRACT_ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
export const CONTRACT_LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
export const CONTRACT_MEDIA_TYPE = 'application/scim+json';
export const CONTRACT_USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const CONTRACT_PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
export const CONTRACT_ENTERPRISE_SCHEMA = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';

/** A SCIM error body. */
export interface ContractErrorBody {
  schemas: string[];
  status: string;
  detail?: string;
  scimType?: string;
}

/** Reads a JSON response body as an object. */
export async function readObject(response: Response): Promise<Record<string, unknown>> {
  return await response.json<Record<string, unknown>>();
}

/** The parts of an error response the SCIM contract fixes, read for one assertion. */
export async function scimErrorOf(response: Response) {
  const body = await response.json<ContractErrorBody>();
  return {
    status: response.status,
    contentType: response.headers.get('content-type'),
    body,
    hasCode: Object.hasOwn(body, 'code'),
  };
}

/** What {@link scimErrorOf} reads for a SCIM error with this status (and scimType). */
export function scimErrorShape(status: number, scimType?: string) {
  return {
    status,
    contentType: CONTRACT_MEDIA_TYPE,
    body: expect.objectContaining({
      schemas: [CONTRACT_ERROR_SCHEMA],
      status: status.toString(),
      ...(scimType ? { scimType } : {}),
    }),
    hasCode: false,
  };
}
