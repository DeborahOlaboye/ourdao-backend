// @ts-check
import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  eslint.configs.recommended,
  // Type-aware linting (issue #574): the full `recommendedTypeChecked` set
  // surfaces 700+ findings across this codebase (mostly `no-unsafe-*` from
  // untyped mocks in test/), too many to land and review in one PR. Instead
  // this enables only `no-floating-promises` and `no-misused-promises` —
  // the two rules that catch the bug class this codebase has already
  // shipped and fixed once (an async handler whose rejection goes
  // unhandled; see the fixed "async socket handlers on the stream" issue)
  // and would have caught `ConcurrencyLimitError.run()` referencing
  // non-existent `this.tryAcquire`/`this.release`. The rest of the
  // type-checked set is left for a follow-up issue.
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        // tsconfig.json covers src/; tsconfig.test.json additionally covers
        // test/ and scripts/ (and vitest.config.ts) so both are linted with
        // type information.
        project: ['./tsconfig.json', './tsconfig.test.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    // Plain JS config files (this file included, plus .cjs ones like
    // .nsprc.cjs) aren't part of either tsconfig's `include`, so they can't
    // be type-checked — only parsed.
    files: ['**/*.js', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // .cjs files are CommonJS regardless of this package's own `"type":
    // "module"` — they need the CommonJS globals, not the ES module ones
    // the rest of this flat config otherwise assumes.
    files: ['**/*.cjs'],
    languageOptions: {
      globals: { module: 'writable', require: 'readonly' },
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
  {
    rules: {
      // Handlers/routes intentionally use `unknown` query/body shapes and
      // narrow them manually; the recommended no-unused-vars is still useful
      // but shouldn't flag caught errors we deliberately don't inspect.
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  }
)
