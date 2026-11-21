/** Generated files: collapsed by default in the UI. */
const PATTERNS = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)npm-shrinkwrap\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)bun\.lockb?$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)poetry\.lock$/,
  /(^|\/)uv\.lock$/,
  /(^|\/)Pipfile\.lock$/,
  /(^|\/)composer\.lock$/,
  /(^|\/)Gemfile\.lock$/,
  /(^|\/)go\.sum$/,
  /(^|\/)packages\.lock\.json$/,
  /\.min\.(js|css)$/,
  /\.map$/,
  /(^|\/)(dist|build|vendor|node_modules)\//,
  /\.snap$/,
  /\.pb\.go$/,
  /\.g\.dart$/,
  /\.generated\.\w+$/,
];

export const isGenerated = (path: string) => PATTERNS.some((re) => re.test(path));

/** Beyond this, a file is collapsed by default even if it is not generated. */
export const LARGE_DIFF_LINES = 800;
