import type { CodegenConfig } from "@graphql-codegen/cli";

/**
 * GraphQL Code Generator configuration for KubeScope web-ui.
 *
 * Two complementary output files:
 *
 *   src/graphql/generated/schema-types.ts
 *     — Full SDL schema types (scalars, enums, object types, input types)
 *       used by the adapter to type-check domain objects.
 *
 *   src/graphql/generated/graphql.ts  (+ gql.ts, index.ts via client preset)
 *     — Operation-specific types and TypedDocumentNode constants.
 *       Used by urql or the adapter to perform typed queries.
 *
 * Run: npx graphql-codegen
 */
const config: CodegenConfig = {
  schema: "src/graphql/schema.graphql",
  documents: ["src/graphql/operations.graphql"],
  generates: {
    // ── 1. Full schema type definitions (object types, enums, inputs, scalars) ─
    "src/graphql/generated/schema-types.ts": {
      plugins: ["typescript"],
      config: {
        scalars: {
          DateTime: "string",
          JSON: "Record<string, unknown>",
        },
        // Use string literal unions for ergonomic usage
        enumsAsTypes: true,
        avoidOptionals: false,
        strictScalars: false,
      },
    },

    // ── 2. Operation types + TypedDocumentNode constants (client preset) ───────
    "src/graphql/generated/": {
      preset: "client",
      presetConfig: {
        gqlTagName: "gql",
        // Fragment masking disabled — operator console uses direct types
        fragmentMasking: false,
      },
      config: {
        scalars: {
          DateTime: "string",
          JSON: "Record<string, unknown>",
        },
        enumsAsTypes: true,
        documentMode: "documentNode",
        inlineFragmentTypes: "combine",
      },
    },
  },
};

export default config;
