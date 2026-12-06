import config from "./vitest.config.mjs";

// Stryker runs the tests in one worker, with its coverage on every line: the git tests run slower.
export default { ...config, test: { ...config.test, testTimeout: 120_000 } };
