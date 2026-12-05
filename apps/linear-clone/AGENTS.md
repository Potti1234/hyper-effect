# Working on Linear

This is a hyper-effect app. Before changing it, load the `hyper-effect` skill; it explains the architecture, the rules and where to find working references.

- Pages are Effect UI components whose renderer runs on the server, one per open page, declared with `Hyper.page`. Keep update and view pure; side effects are Commands.
- A Command that uses the app's services is a `Command.Service`; its layer goes into `src/main.ts`.
- The browser posts events, not Messages: a page receives only what its view binds. Re-check permissions in update.
- Commands run on the server: no `window`, `document` or `localStorage`.
- Keyboard shortcuts are one `HtmlSubscription.keySequences` (`src/app/shortcuts`); focus is `HtmlCommand.focus` with an `Html.ref`.
- What must happen in the browser before the server answers (J/K moving the selection) is a Mount (`src/app/view/selection.ts`), registered in the client entry `src/client.ts` next to the kit.
- Done means: `npm run typecheck`, `npm test` and `npm run check` (against `npm start`) pass.
