import js from "@eslint/js"
import react from "eslint-plugin-react"
import reactHooks from "eslint-plugin-react-hooks"
import globals from "globals"

// Formatting is left to Prettier.
export default [
  {ignores: ["build/", "public/"]},
  js.configs.recommended,
  {
    files: ["**/*.{js,jsx}"],
    plugins: {react, "react-hooks": reactHooks},
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: {ecmaFeatures: {jsx: true}},
      globals: {...globals.browser, ...globals.node},
    },
    settings: {react: {version: "detect"}},
    rules: {
      // Destructuring can leave fields out of a rest object.
      "no-unused-vars": ["error", {ignoreRestSiblings: true}],
      // So variables only used in JSX count as used.
      "react/jsx-uses-vars": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    files: ["**/__tests__/**", "**/*.test.{js,jsx}"],
    languageOptions: {globals: globals.vitest},
  },
]
