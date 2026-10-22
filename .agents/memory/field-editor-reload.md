---
name: Field editor reload after save
description: Why the placement editor must not reload fields from a cached annotation query during refetch
---

After a save, the placement editor reloads local fields from the annotations query. It must wait until that query has finished refetching.

**Why:** Invalidation keeps the pre-save rows in the cache while refetching. Loading them restored deleted annotation ids; the next save removed the live rows, then failed with a 404 when updating a stale id. A production draft lost all fields this way in October 2026.

**How to apply:** Any editor save path should compare with fresh server annotations, recreate fields whose ids are missing, and reset undo/redo when fields are replaced from the server.
