// Mutation testing. Mutate only the code under review, for instance:
//   npx stryker run --mutate "src/core/scores.ts:40-80"
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: "vitest",
  vitest: { configFile: "vitest.stryker.config.mjs" },
  coverageAnalysis: "perTest",
  mutate: ["src/**/*.ts", "web/**/*.ts"],
  reporters: ["clear-text", "progress"],
  tempDirName: ".stryker-tmp",
  // Stryker rewrites tsconfig.json with the JavaScript API of TypeScript, which TypeScript 7 no longer has.
  // tsconfig.json has no extends or references to rewrite, so point Stryker at a file that does not exist.
  tsconfigFile: "stryker-skips-tsconfig.json",
};
