---
'@leed-ai/better-auth-scim-d1': patch
---

Accept a PATCH whose path is the whole Enterprise User extension when its value also declares `schemas: ["urn:ietf:params:scim:schemas:extension:enterprise:2.0:User"]`, as clients that serialize the extension as its own object send. It used to fail with `invalidPath`. Found by scim2-tester.
