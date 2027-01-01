import eslint from "@eslint/js";
import prettierConfig from "eslint-config-prettier";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["dist/**", "coverage/**", "node_modules/**", ".agents/**"]),

  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // GHC -Wincomplete-patterns equivalent: exhaustive switches on discriminated unions,
      // and disallow catch-all `default:` on already-exhaustive unions so adding a variant fails loudly.
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        {
          allowDefaultCaseForExhaustiveSwitch: false,
          requireDefaultForNonUnion: true,
        },
      ],

      // Protect opaque branded types & force real narrowing instead of unchecked `as` casts.
      // (`as const` remains allowed; the sole trusted cast lives in `src/shared/brand.ts`.)
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],

      // Ban `!` (TypeScript's `fromJust`).
      "@typescript-eslint/no-non-null-assertion": "error",

      // Force explicit handling of `undefined`, `null`, empty strings, and `0` instead of truthy coercions.
      "@typescript-eslint/strict-boolean-expressions": [
        "error",
        {
          allowString: false,
          allowNumber: false,
          allowNullableObject: false,
          allowNullableBoolean: false,
          allowNullableString: false,
          allowNullableNumber: false,
          allowAny: false,
        },
      ],

      // Explicit module boundary signatures (like Haskell top-level type signatures).
      "@typescript-eslint/explicit-module-boundary-types": "error",

      // Uniform algebraic `type` aliases (records, sums, brands, tuples) with no declaration merging.
      "@typescript-eslint/consistent-type-definitions": ["error", "type"],

      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],

      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],

      // Prefer discriminated/literal unions over TypeScript `enum`.
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSEnumDeclaration",
          message:
            "Avoid TypeScript `enum`. Use a string-literal union or discriminated union instead.",
        },
      ],

      // Enforce a single PostgreSQL pool seam so error handling and socket draining cannot be bypassed.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "pg",
              message:
                "Use `createDatabaseClient` from `src/infrastructure/db/client.ts` instead of importing `pg` directly.",
            },
          ],
        },
      ],

      eqeqeq: ["error", "always"],
      "no-var": "error",
      "prefer-const": "error",
      "no-param-reassign": "error",

      // Prevent deeply nested control flow, callback pyramids, and bloated function bodies.
      // Modified cyclomatic complexity counts an entire exhaustive `switch` as +1 so
      // discriminated-union dispatch is never penalized.
      "max-depth": ["error", 3],
      "max-nested-callbacks": ["error", 3],
      complexity: ["error", { max: 12, variant: "modified" }],
      "max-lines-per-function": [
        "error",
        { max: 80, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
    },
  },

  {
    files: ["**/*.test.ts"],
    rules: {
      // Vitest suites naturally nest `describe`/`it`/`fc.property` callbacks and span long blocks.
      "max-depth": "off",
      "max-nested-callbacks": "off",
      complexity: "off",
      "max-lines-per-function": "off",
    },
  },

  {
    files: ["src/infrastructure/db/client.ts"],
    rules: {
      "no-restricted-imports": "off",
    },
  },

  {
    files: ["**/*.mjs", "**/*.cjs", "**/*.js"],
    ...tseslint.configs.disableTypeChecked,
  },

  prettierConfig,
);
