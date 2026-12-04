export default {
  test: {
    globalSetup: ["tests/global-setup.ts"],
    // Many tests run real git commands and worktrees: 5 s is too short on a loaded machine.
    testTimeout: 30_000,
  },
};
