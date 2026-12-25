# Baseline: the original implementation (a06edae), 2026-12-04

Run on Windows 11, Node 24/26, one machine. Port 3000 is taken by another
process on this machine, so the browser checks ran against servers on spare
ports (`URL=http://localhost:3055 ...`, admin on 3255).

| Check | Result |
|---|---|
| `npm test` | 65 files, 319 passed, 3 skipped (77 s) |
| `npm run typecheck` | clean (521 s) |
| `npm run lint` | clean (50 s) |
| `check:dispatch` (0–300 ms POST latency) | 24/24 |
| `check:browser` (greeter, 300 ms) | counter, ticking time, slow and fast typing, Enter submit; 12 posts; no console errors |
| `check:inputs` | 6/6 |
| `check:restart` | 4/4 |
| `check:admin` (0–300 ms) | 24/24 |
| `apps/starter` `check` | 11/11 (recorded later on the same commit) |
| `apps/linear-clone` `check` | 53/53 (recorded later on the same commit) |
| `check:pack`, `check:create` | not run: `pack.mjs` creates symlinks, EPERM without Windows developer mode |
| `check:crease` | not run: `tools/crease/drift.mjs` builds a `C:\C:\...` path on Windows (pre-existing) |

The dispatch check steps, for comparing after the port:

1. signed-out visit goes to the sign-in page and back
2. the board is served with a nonce-based Content-Security-Policy
3. map island boots (state=ready)
4. marker click selects the incident on the server
5. list click selects on the server; the map highlights and focuses the marker
6. toggle-group filters on the server; markers follow
7. arrow keys move focus in the toggle-group
8. Enter on the focused filter selects it
9. search filters on the server
10. empty report shows Schema errors for title and location
11. map click sets the draft location; the map shows the draft pin
12. report submitted with the latest title despite the race (ordered events)
13. new incident is selected and the form is cleared
14. presence: A sees two dispatchers on duty
15. live: B takes the new incident and A's board updates without reload
16. detail page posts a comment
17. board shows the comment count and activity live
18. the map was never rebuilt by a morph
19. pending indicator while an event is in flight
20. unknown incident answers 404
21. sign out leads to the sign-in page
22. the other tab's next event sends it to sign in
23. no console errors (A)
24. no console errors (B)
