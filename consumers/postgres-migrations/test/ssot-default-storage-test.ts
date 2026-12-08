import {strict as assert} from "node:assert";
import {sqlTypes, type ValidationResult} from "system-definition";
import {decodeSqlSsot, projectSsotSchema} from "../src/sql-mapping";
import {generateCreate} from "../src/generate-create";
import {captureMigrationState, jsonBytes, readStateBytes, stateReference} from "../src/migration-store";
import {snapshot, mapping} from "./fixtures/key-storage-fixture";
import type {PostgresColumnStorageDef} from "../src/postgres-storage";

type IsAssignable<A, B> = [A] extends [B] ? true : false;
type Expect<T extends true> = T;
type Shape = {
    typeModifiers?: readonly number[] | null;
    identity?: "byDefault" | "always" | null;
    defaultExpression?: string | null;
};
const typeContracts: [
    Expect<IsAssignable<PostgresColumnStorageDef, Shape>>,
    Expect<IsAssignable<Shape, PostgresColumnStorageDef>>,
    Expect<IsAssignable<{defaultExpression: number}, PostgresColumnStorageDef> extends false ? true : false>,
] = [true, true, true];

const postgresMapping = {...mapping, text: sqlTypes.varchar};
const expression = "''::character varying";
const storage = (defaultExpression: unknown) => ({entities: {items: {
    columns: {slug: {typeModifiers: [16], defaultExpression}},
}}});

function value<T>(result: ValidationResult<T>): T {
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    return result.value;
}

describe("typed PostgreSQL column defaults", () => {
    it("carries a physical default into the ordinary schema and CREATE SQL", () => {
        assert.ok(typeContracts.every(Boolean));
        const schema = value(projectSsotSchema(value(decodeSqlSsot(snapshot, postgresMapping, storage(expression))), "public"));
        const slug = schema.objects.find(object => object.kind === "column" && object.identity.name === "slug");
        assert.ok(slug?.kind === "column");
        assert.equal(slug.defaultExpression, expression);
        const sql = value(generateCreate(schema)).statements.map(statement => statement.text).join("\n");
        assert.ok(sql.includes("DEFAULT " + expression));
    });

    it("round-trips declared defaults and detects their changes in release hashes", async () => {
        const capture = async (defaultExpression: unknown) => value(await captureMigrationState(
            value(decodeSqlSsot(snapshot, postgresMapping, storage(defaultExpression))), "public", "defaults"));
        const original = await capture(expression);
        assert.deepEqual(value(await readStateBytes(jsonBytes(original))), original);
        const changed = await capture("'general'::character varying");
        assert.notEqual(stateReference(changed).releaseHash, stateReference(original).releaseHash);
    });

    it("leaves the existing state and release hash unchanged when no default is declared", async () => {
        const old = {entities: {items: {columns: {slug: {typeModifiers: [16]}}}}};
        const capture = async (input: unknown) => value(await captureMigrationState(
            value(decodeSqlSsot(snapshot, postgresMapping, input)), "public", "defaults"));
        const original = await capture(old);
        assert.deepEqual(await capture(storage(null)), original);
    });

    it("accepts a single SQL value expression and rejects malformed or contradictory definitions", () => {
        value(decodeSqlSsot(snapshot, postgresMapping, storage("lower('A;B')")));
        for (const invalid of ["", "   ", 5, ")", "''; SELECT 1", "1 UNIQUE", "1, 2", "1 NOT NULL", "1 -- tail"]) {
            assert.equal(decodeSqlSsot(snapshot, postgresMapping, storage(invalid)).ok, false);
        }
        const contradictory = {entities: {items: {columns: {id: {identity: "byDefault", defaultExpression: "1"}}}}};
        assert.equal(decodeSqlSsot(snapshot, postgresMapping, contradictory).ok, false);
    });
});
