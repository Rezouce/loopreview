import { configDefaults } from "vitest/config";

export default {
  test: {
    globalSetup: ["tests/global-setup.ts"],
    // Many tests run real git commands and worktrees: 5 s is too short on a loaded machine.
    testTimeout: 30_000,
    // A Stryker run that stops early leaves its copy of the project, tests included, in .stryker-tmp.
    exclude: [...configDefaults.exclude, ".stryker-tmp/**"],
  },
};
