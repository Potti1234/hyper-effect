import { EFFECT_UI_IMPORTS, EFFECT_UI_TEST_IMPORTS, type ImportRules } from '@hyper-effect/jellyware'

/* What this app's extensions may import, checked before a run goes live
   (`importCheck` in @hyper-effect/jellyware). Effect's root module and the
   Effect UI modules a page or an island is written with
   (`EFFECT_UI_IMPORTS`), the parts of hyper-effect and jellyware that pages
   and extensions need (not `fileStore`, `secretFromEnvironment` or the run
   pipeline), and the app modules listed in AGENTS.md. Not `#app/agent` or
   `#app/styles`: they run programs and watch files. Of the widgets only the
   server side (`chart`, `map`): their browser components are the app's. */

export const importRules: ImportRules = {
  allow: [
    ...EFFECT_UI_IMPORTS,
    {
      module: '@hyper-effect/core',
      names: [
        'page',
        'PageHost',
        'PageNotFound',
        'PageRedirect',
        // Navigation as Commands, which each session provides.
        'PushUrl',
        'ReplaceUrl',
        'LoadUrl',
        'memoizeLast',
        'sampleLatest',
      ],
    },
    {
      module: '@hyper-effect/jellyware',
      names: [
        'Badge',
        'BadgeTone',
        'Contributions',
        'DataError',
        'ExtensionData',
        'ExtensionIslands',
        'ExtensionSettings',
        'NavEntry',
        'SlotAction',
        'SlotCard',
        'SlotContent',
        'SlotItem',
        'defineIsland',
        'islandView',
      ],
    },
    // An island's browser side (it runs in a sandboxed frame).
    '=@hyper-effect/jellyware/island',
    '=#app/extensions',
    '=#app/domain',
    '=#app/store',
    '#app/view/*',
    // Charts and maps that run in the browser (islands the app ships).
    '=#app/widgets/chart',
    '=#app/widgets/map',
  ],
  // Test files: the test runner, Effect UI's Story and HtmlScene, serving a
  // page over HTTP, and the seed data.
  testAllow: ['@effect/vitest', '=vitest', ...EFFECT_UI_TEST_IMPORTS, '=@hyper-effect/core/testing', '=#app/seed'],
}
