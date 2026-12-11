// ArchiSign lint rules (part of the pre-publish gate and GitHub CI).
// Pragmatic set: correctness, unhandled promises, React hook rules, and a
// guard against logging personal data. Style is left to the existing code.
// Exceptions must be line-scoped (`eslint-disable-next-line <rule> -- why`).
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

// Property / variable names that hold personal data in this app. Logging them
// through console.* is blocked; use record IDs or fixed reason codes instead
// (intentional audit records go through the audit service, not the console).
const PERSONAL_DATA_NAMES =
  "^(email|emails|signerEmail|senderEmail|actorEmail|recipient|recipients|to|fullName|signerName|displayName|phone|ipAddress|signerIpAddress|signerUserAgent|otp|otpCode|accessToken)$";

const noPersonalDataInConsole = [
  {
    selector: `CallExpression[callee.object.name='console'] MemberExpression[property.name=/${PERSONAL_DATA_NAMES}/]`,
    message: "Do not log personal data or secrets to the console; log record IDs or fixed reason codes (see .agents/memory/privacy-safe-diagnostics.md).",
  },
  {
    selector: `CallExpression[callee.object.name='console'] > Identifier[name=/${PERSONAL_DATA_NAMES}/]`,
    message: "Do not log personal data or secrets to the console; log record IDs or fixed reason codes.",
  },
  {
    selector: `CallExpression[callee.object.name='console'] TemplateLiteral Identifier[name=/${PERSONAL_DATA_NAMES}/]`,
    message: "Do not interpolate personal data or secrets into console output.",
  },
];

export default tseslint.config(
  {
    ignores: [
      ".*/**", // .cache, .local, .agents, .pythonlibs, ...
      "dist/**",
      "node_modules/**",
      "backups/**",
      "test-results/**",
      "screenshots/**",
      "generated-artifacts/**",
      "artifacts/**",
      "attached_assets/**",
      "server/replit_integrations/**", // generated wrappers; do not hand-edit
      "client/src/components/ui/**", // vendored shadcn components
      "**/*.cjs",
    ],
  },
  {
    files: ["client/src/**/*.{ts,tsx}", "server/**/*.ts", "shared/**/*.ts", "scripts/**/*.ts", "script/**/*.ts", "tests/**/*.ts", "*.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    plugins: { "react-hooks": reactHooks },
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: {
        // Covers app code plus tests, scripts and root config files.
        project: "./tsconfig.eslint.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Unhandled promises: errors vanish silently. Use `await`, `.catch()`, or `void` (deliberate fire-and-forget).
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          ignoreVoid: true,
          // node:test registers and runs tests itself; its returned promises are not meant to be awaited.
          allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite", "before", "after", "beforeEach", "afterEach"] }],
        },
      ],
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "no-restricted-syntax": ["error", ...noPersonalDataInConsole],

      // Existing code style; not enforced (out of scope: style-only rewrites).
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      // `declare global { namespace Express { ... } }` is the standard Express request augmentation.
      "@typescript-eslint/no-namespace": ["error", { allowDeclarations: true }],
    },
  },
);
