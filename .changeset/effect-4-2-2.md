---
"@hyper-effect/core": patch
---

Require Effect 4.2.2 and use its public Renderer.hydrate API. The browser build registers kit and app Mounts. Standalone apps can remove the Effect patch and, if unused, the patch-package install hook.
