# @hyper-effect/core

## 0.2.0-next.1

### Patch Changes

- [`3f5544c`](https://github.com/Potti1234/hyper-effect/commit/3f5544cc6584d5a8a4f824dfc42bcff4cbf14ea5) Thanks [@Potti1234](https://github.com/Potti1234)! - Require Effect 4.2.1. It ships two of the three changes the Effect patch made (the arguments stream for mounts that run elsewhere, and kit menus that bind no hover listeners without hover highlighting), so `patches/effect+4.2.1.patch` keeps only the registry of Mounts by name.

## 0.2.0-next.0

### Minor Changes

- [#17](https://github.com/Potti1234/hyper-effect/pull/17) [`142c788`](https://github.com/Potti1234/hyper-effect/commit/142c788b6c4380eb4b7df44320de0e08b8a9f39f) Thanks [@Potti1234](https://github.com/Potti1234)! - Run pages and browser islands on Effect UI. The release includes the renderer host, browser mount bridge, and standalone generator support for the required Effect patch. Apps using Foldkit must migrate their pages and islands to Effect UI.

## 0.1.2

### Patch Changes

- [#15](https://github.com/Potti1234/hyper-effect/pull/15) [`dd81329`](https://github.com/Potti1234/hyper-effect/commit/dd81329ec7b568186378b5c4947bdfbc56febb5d) Thanks [@Potti1234](https://github.com/Potti1234)! - Own live sessions and snapshot workers in the server layer's scope. Shutdown interrupts session commands, waits for in-flight and final snapshot writes before releasing the store, and retains snapshots for restart instead of leaving detached writers running.

## 0.1.1

### Patch Changes

- [#13](https://github.com/Potti1234/hyper-effect/pull/13) [`2734c31`](https://github.com/Potti1234/hyper-effect/commit/2734c31e922d03a1ea658bafee004165863073fe) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - `OnScroll` posts the final scroll position: its 150 ms throttle now also fires on the trailing edge, so a page that renders what is in view (a server-windowed list) no longer stops short of where scrolling ended.

## 0.1.0

### Minor Changes

- [#4](https://github.com/Potti1234/hyper-effect/pull/4) [`9309b0a`](https://github.com/Potti1234/hyper-effect/commit/9309b0a67f0eaed8e6f4c9f3be547a71fb60f934) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - First published release: Foldkit programs on the server with Effect and Datastar, Foldkit islands, and `npm create hyper-effect`.

### Patch Changes

- [#10](https://github.com/Potti1234/hyper-effect/pull/10) [`fe30638`](https://github.com/Potti1234/hyper-effect/commit/fe30638192b483353bd2a52317aa4cfeb3f56d23) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - Package READMEs show how to install. First stable release, published with npm trusted publishing.

## 0.1.0-alpha.0

### Minor Changes

- [#4](https://github.com/Potti1234/hyper-effect/pull/4) [`9309b0a`](https://github.com/Potti1234/hyper-effect/commit/9309b0a67f0eaed8e6f4c9f3be547a71fb60f934) Thanks [@devin-ai-integration](https://github.com/apps/devin-ai-integration)! - First published release: Foldkit programs on the server with Effect and Datastar, Foldkit islands, and `npm create hyper-effect`.
