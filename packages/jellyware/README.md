# Jellyware

Jellyware loads extensions into a Hyper Effect application. Extensions can contribute pages, commands, slots, and browser islands. The [example application](https://github.com/Potti1234/hyper-effect/tree/main/examples/jellyware) shows how the host declares the services and extension points available to them.

Use Node 26 for the extension host, and pin the app to the same Effect and Hyper Effect versions as the Jellyware release. Apply the Hyper Effect patch for Effect 4.2.0 in the app's root package.

Graft 0.7.0 declares Effect 4.1 peers. Until a compatible Graft release is available, add this override to the consuming npm application's root `package.json` alongside its Effect and platform-node 4.2.0 dependencies.

```json
{
  "overrides": {
    "@graftland/graft": {
      "effect": "$effect",
      "@effect/platform-node": "4.2.0"
    }
  }
}
```
