# Pure core modules are shared with the web UI

The model, the manifest validation and the approval rules are modules without disk or git access
(`model.ts`, `manifest.ts`, `approval.ts`). The web UI imports them, so the browser and the server apply
the same rules, such as "ready" in the project counter and in the review page. The code grouping
(`grouping.ts`) is pure too, but runs on the server: the UI only displays its result from the review
view. Anything that needs the repository (exact unpublished commit count, missing branch) is computed by
`Reviews` and passed in. The web UI's own logic (`status.ts`, `code.ts`, `diagram.ts`) is also pure
functions, tested without a browser.
