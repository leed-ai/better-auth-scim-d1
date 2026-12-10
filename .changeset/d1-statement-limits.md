---
'@leed-ai/better-auth-scim-d1': patch
---

Keep every statement within Cloudflare D1's per-statement limits (100 bound parameters, 100 KB): statements over lists of Group members, role grants, subject revisions and ids bind the list as JSON and split it across several statements in the same batch when it is longer than 64 KB, so a 1,000-member Group change with long ids no longer builds a statement D1 refuses.
