/**
 * Schema validation script for KubeScope GraphQL SDL.
 *
 * Uses the reference graphql package's `buildSchema` + `validateSchema` to
 * assert the SDL is syntactically and semantically correct with zero errors.
 *
 * Run: node src/graphql/validate-schema.mjs
 */
import { buildSchema, validateSchema } from "graphql";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const sdlPath = join(__dirname, "schema.graphql");

let sdl;
try {
  sdl = readFileSync(sdlPath, "utf8");
  console.log(`Read schema from: ${sdlPath}`);
} catch (err) {
  console.error(`ERROR: could not read schema file — ${err.message}`);
  process.exit(1);
}

let schema;
try {
  schema = buildSchema(sdl, { assumeValidSDL: false });
  console.log("SDL parse succeeded ✓");
} catch (err) {
  console.error(`PARSE ERROR: ${err.message}`);
  process.exit(1);
}

const errors = validateSchema(schema);

if (errors.length === 0) {
  console.log("Schema validation: PASSED — 0 errors ✓");
  console.log();
  console.log("── Schema summary ────────────────────────────────────────────");
  const typeMap = schema.getTypeMap();
  const userTypes = Object.values(typeMap).filter((t) => !t.name.startsWith("__"));
  const scalars = userTypes.filter((t) => t.constructor.name === "GraphQLScalarType");
  const enums = userTypes.filter((t) => t.constructor.name === "GraphQLEnumType");
  const objects = userTypes.filter((t) => t.constructor.name === "GraphQLObjectType");
  const inputs = userTypes.filter((t) => t.constructor.name === "GraphQLInputObjectType");
  const unions = userTypes.filter((t) => t.constructor.name === "GraphQLUnionType");

  console.log(`  Scalars  (${scalars.length}): ${scalars.map((t) => t.name).join(", ")}`);
  console.log(`  Enums    (${enums.length}): ${enums.map((t) => t.name).join(", ")}`);
  console.log(`  Objects  (${objects.length}): ${objects.map((t) => t.name).join(", ")}`);
  console.log(`  Inputs   (${inputs.length}): ${inputs.map((t) => t.name).join(", ")}`);
  console.log(`  Unions   (${unions.length}): ${unions.map((t) => t.name).join(", ")}`);
  const queryType = schema.getQueryType();
  const mutationType = schema.getMutationType();
  const subscriptionType = schema.getSubscriptionType();
  if (queryType) {
    console.log(`  Query fields: ${Object.keys(queryType.getFields()).join(", ")}`);
  }
  if (subscriptionType) {
    console.log(`  Subscription fields: ${Object.keys(subscriptionType.getFields()).join(", ")}`);
  }
  if (mutationType) {
    console.log(`  Mutation fields: ${Object.keys(mutationType.getFields()).join(", ")}`);
  }
  console.log("──────────────────────────────────────────────────────────────");
  process.exit(0);
} else {
  console.error(`Schema validation: FAILED — ${errors.length} error(s)`);
  for (const err of errors) {
    console.error(`  • ${err.message}`);
  }
  process.exit(1);
}
