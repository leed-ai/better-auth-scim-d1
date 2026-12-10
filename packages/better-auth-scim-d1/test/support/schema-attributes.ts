// SPDX-License-Identifier: MIT
// Derived from @better-auth/scim 1.7.30 (packages/scim/src/schema-conformance.test.ts), Copyright (c) 2024 - present, Bereket Engida. See NOTICE.

/** A discovery schema attribute, as far as the conformance tests read it. */
export interface SchemaAttribute {
  name: string;
  subAttributes?: readonly SchemaAttribute[];
}

/** The named attribute; fails when the schema does not declare it. */
export function getAttribute(attributes: readonly SchemaAttribute[], name: string): SchemaAttribute {
  const attribute = attributes.find((candidate) => candidate.name === name);
  if (!attribute) throw new Error(`Expected ${name} attribute`);
  return attribute;
}

/** The named sub-attribute of a complex attribute. */
export function getSubAttribute(attribute: SchemaAttribute, name: string): SchemaAttribute {
  if (!attribute.subAttributes) throw new Error(`Expected ${attribute.name} to have sub-attributes`);
  return getAttribute(attribute.subAttributes, name);
}
