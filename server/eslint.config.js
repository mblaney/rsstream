import js from "@eslint/js"
import globals from "globals"

// Formatting is left to Prettier.
export default [
  {ignores: ["radata/"]},
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.node,
    },
    rules: {
      // Destructuring can leave fields out of a rest object.
      "no-unused-vars": ["error", {ignoreRestSiblings: true}],
    },
  },
]
