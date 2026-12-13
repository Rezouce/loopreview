import { configDefaults } from "vitest/config";

export default {
  test: {
    // Vitest runs the files in parallel and the tests of a file one after the other: a file of git
    // tests that takes much more than a minute holds the whole run back, so split it (what its
    // parts share goes in tests/<name>-shared.ts).
    globalSetup: ["tests/global-setup.ts"],
    // Many tests run real git commands and worktrees: on a machine other agents load, one of them
    // took more than 30 s, so the limit only catches a test that hangs.
    testTimeout: 120_000,
    // A Stryker run that stops early leaves its copy of the project, tests included, in .stryker-tmp.
    exclude: [...configDefaults.exclude, ".stryker-tmp/**"],
  },
};
