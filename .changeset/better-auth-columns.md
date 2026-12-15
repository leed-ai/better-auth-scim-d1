---
'@leed-ai/better-auth-scim-d1': minor
---

`betterAuthColumns` names the columns of Better Auth's `user` and `session` tables when they differ from what Better Auth's schema configures, for example snake_case columns that a query-builder plugin (such as Kysely's `CamelCasePlugin`) maps to Better Auth's camelCase fields. `'snake_case'` converts each configured column name; a function `({ model, field, column }) => string` maps each column, `id` included. The default, `'as-configured'`, keeps the current behaviour: model names, `usePlural` and `fieldName` mappings as Better Auth configures them. A host no longer needs to wrap the D1 binding to rewrite the plugin's SQL.

`'snake_case'` matches Kysely's `CamelCasePlugin` with its default options (`userID` becomes `user_id`, `line1Name` becomes `line1_name`); for other dialect options, pass a function.
