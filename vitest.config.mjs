import { configDefaults } from "vitest/config";

export default {
  test: {
    globalSetup: ["tests/global-setup.ts"],
    // Many tests run real git commands and worktrees: 5 s is too short on a loaded machine. The
    // end-to-end CLI test takes about 10 s alone and over 30 s while every file runs at once.
    testTimeout: 60_000,
    // A Stryker run that stops early leaves its copy of the project, tests included, in .stryker-tmp.
    exclude: [...configDefaults.exclude, ".stryker-tmp/**"],
  },
};
