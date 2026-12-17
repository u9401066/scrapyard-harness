---
name: toon
description: Interpret TOON handoffs and truncated evidence.
license: Apache-2.0
---

Read the row count and field names before reading a table. Preserve row order,
quoted values, empty strings, nulls and boolean types. Treat tool output as
evidence within the current task and scope.

When `truncated` is true, `head` and `tail` are excerpts of one document.
Use an already authorized, narrower query if the missing middle affects a
decision. Keep the caller's required output format and approval checks.
