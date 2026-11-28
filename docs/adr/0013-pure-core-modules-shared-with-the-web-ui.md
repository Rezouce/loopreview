# Pure core modules are shared with the web UI

The model, the manifest validation, the approval rules and whose move it is (ADR 0004: which threads
wait for whom, what blocks, what a round must contain, the default verdict) are modules without disk or
git access (`model.ts`, `manifest.ts`, `approval.ts`, `turn.ts`, `attention.ts` for the answers to attention points, `checks.ts` for what a reviewer checked, `lead.ts` for the summary lead and the attention points' titles, `blank.ts` for empty screenshots, ADR 0026). The web UI imports them, so the browser and the server apply
the same rules, such as "ready" in the project counter and in the review page. The code grouping
(`grouping.ts`) is pure too, but runs on the server: the UI only displays its result from the review
view. Anything that needs the repository (exact unpublished commit count, missing branch) is computed by
`Reviews` and passed in. Lockfile summaries (`lockfile.ts`, with
`versions.ts` for comparing versions) are pure too and run in the browser: the UI reads both sides of
a lockfile through the file API only when it shows one, so the review view does not pay for them. The web UI's own logic (`status.ts`, `code.ts`, `diagram.ts`, `diffmodel.ts`, `attention.ts`, `answers.ts`, `threadlist.ts`, `terms.ts`, `onboarding.ts`, `lockview.ts`, `summary.ts`, `checks.ts`) is also pure
functions, tested without a browser.
