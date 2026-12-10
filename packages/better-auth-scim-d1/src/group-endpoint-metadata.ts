// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/group-provisioning.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.
import { HIDE_METADATA } from '@better-auth/core/api';

import { SCIM_RESOURCE_SCHEMA_REGISTRY } from './resource-schema-registry.ts';
import { SCIMErrorOpenAPISchemas } from './scim-error.ts';
import {
  createSCIMOpenAPIContent,
  defineSCIMEndpointMetadata,
  SCIM_REQUEST_MEDIA_TYPES,
} from './scim-metadata.ts';

const { openAPISchema: OpenAPIGroupResourceSchema } = SCIM_RESOURCE_SCHEMA_REGISTRY.Group;

/** Endpoint metadata for a Group endpoint: hidden from the app's OpenAPI by default, SCIM media types. */
export function groupEndpointMetadata(
  summary: string,
  status: '200' | '201' | '204',
  description: string,
  list = false,
) {
  const schema = list
    ? {
        type: 'object',
        properties: {
          totalResults: { type: 'number' },
          itemsPerPage: { type: 'number' },
          startIndex: { type: 'number' },
          Resources: { type: 'array', items: OpenAPIGroupResourceSchema },
        },
      }
    : OpenAPIGroupResourceSchema;
  return defineSCIMEndpointMetadata({
    ...HIDE_METADATA,
    allowedMediaTypes: SCIM_REQUEST_MEDIA_TYPES,
    openapi: {
      summary,
      responses: {
        [status]: { description, ...(status === '204' ? {} : { content: createSCIMOpenAPIContent(schema) }) },
        ...SCIMErrorOpenAPISchemas,
      },
    },
  });
}
