---
'@leed-ai/better-auth-scim-d1': minor
---

Hook answers are checked at runtime. A rejection's `status` must be 400, 403 or 409, its `detail` a string and its `scimType`, when given, one RFC 7644 defines; `identity.resolveUser` must answer `create`, `link` with a non-empty `userId` and a `profile` of `manage` or `preserve`, or a rejection. Any other answer, from `resolveUser`, `identity.validateUser` or `authorizeConnection`, answers a SCIM 500 and writes nothing. Before, an unknown `resolveUser` answer was treated as `create`, and a rejection status was passed through unchecked. `null` means the same as `undefined` for every hook: allow for `authorizeConnection`, accept for `identity.validateUser`, create for `resolveUser`. `identity.validateUser` does not take `{ action: 'allow' }`; only `authorizeConnection` does.
