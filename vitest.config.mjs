// The CLI and agent tests run many git commands in a row: the default 5 s is not always
// enough on a busy machine.
export default {
  test: {
    testTimeout: 30_000,
    // One temporary folder per run, deleted at the end (tests/global-setup.ts).
    globalSetup: ["tests/global-setup.ts"],
  },
};
