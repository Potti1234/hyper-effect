---
"@hyper-effect/core": patch
---

Require Effect 4.2.1. It ships two of the three changes the Effect patch made (the arguments stream for mounts that run elsewhere, and kit menus that bind no hover listeners without hover highlighting), so `patches/effect+4.2.1.patch` keeps only the registry of Mounts by name.
