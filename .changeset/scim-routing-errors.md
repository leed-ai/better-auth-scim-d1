---
'@leed-ai/better-auth-scim-d1': patch
---

Answer requests no endpoint serves with SCIM errors instead of empty responses: an unknown path under `/scim/v2` gets a SCIM 404, a method an endpoint does not serve (such as `POST /ServiceProviderConfig`) a 405 with `Allow`, and `/Bulk`, `/Me` and root-level `/.search` a 501. Adds `POST /Users/.search` and `POST /Groups/.search` (RFC 7644 section 3.4.3), answered like the `GET` list query. Found by running scim2-tester against the example Worker.
