import { validate } from "@hyperjump/json-schema/openapi-3-1";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const chanfanaPackage = require.resolve("chanfana/package.json");
const chanfanaCli = path.join(path.dirname(chanfanaPackage), "dist", "cli.js");
const outputName = `.openapi-validation-${randomUUID()}.json`;
const outputPath = path.join(projectRoot, outputName);

function fail(message) {
	console.error(`OpenAPI validation failed: ${message}`);
	process.exitCode = 1;
}

function operation(document, pathName, method) {
	const result = document.paths?.[pathName]?.[method];
	if (!result) {
		throw new Error(`Missing operation ${method.toUpperCase()} ${pathName}`);
	}
	return result;
}

function requestSchema(document, pathName, method, mediaType) {
	const op = operation(document, pathName, method);
	if (op.requestBody?.required !== true) {
		throw new Error(`${method.toUpperCase()} ${pathName} must require a request body`);
	}
	const schema = op.requestBody.content?.[mediaType]?.schema;
	if (!schema || typeof schema !== "object") {
		throw new Error(`${method.toUpperCase()} ${pathName} is missing ${mediaType} schema`);
	}
	return schema;
}

function assertRequiredAlternative(schema, alternatives, label) {
	const actual = schema.anyOf;
	if (!Array.isArray(actual)) {
		throw new Error(`${label} must declare anyOf alternatives`);
	}
	for (const name of alternatives) {
		if (!actual.some((part) => Array.isArray(part.required) && part.required.includes(name))) {
			throw new Error(`${label} must allow a request requiring ${name}`);
		}
	}
}

function assertRequiredFields(schema, fields, label) {
	for (const name of fields) {
		if (!schema.required?.includes(name)) {
			throw new Error(`${label} must require ${name}`);
		}
	}
}

function validateContractDescriptions(document) {
	for (const [pathName, pathItem] of Object.entries(document.paths || {})) {
		for (const [method, op] of Object.entries(pathItem)) {
			if (op && typeof op === "object" && op.requestBody && op.requestBody.required !== true) {
				throw new Error(`${method.toUpperCase()} ${pathName} must require a request body`);
			}
		}
	}

	const loginSchema = requestSchema(document, "/login", "post", "application/json");
	if (!loginSchema.required?.includes("password")) {
		throw new Error("POST /login must require password");
	}
	assertRequiredAlternative(loginSchema, ["email", "username"], "POST /login");

	const createUserSchema = requestSchema(
		document,
		"/user",
		"post",
		"application/json",
	);
	assertRequiredFields(
		createUserSchema,
		["username", "email", "password", "access"],
		"POST /user",
	);

	const userUpdateSchema = requestSchema(
		document,
		"/user/{user_id}",
		"put",
		"application/json",
	);
	assertRequiredAlternative(
		userUpdateSchema,
		["username", "email", "password", "access"],
		"PUT /user/{user_id}",
	);

	const createPostSchema = requestSchema(
		document,
		"/posts",
		"post",
		"multipart/form-data",
	);
	assertRequiredFields(
		createPostSchema,
		["display_name", "title", "file"],
		"POST /posts",
	);
	if (createPostSchema.properties?.contents?.type !== "string") {
		throw new Error("POST /posts contents must be an optional multipart string");
	}

	const postUpdateSchema = requestSchema(
		document,
		"/posts/{post_id}",
		"put",
		"multipart/form-data",
	);
	assertRequiredAlternative(
		postUpdateSchema,
		["display_name", "title", "contents", "file"],
		"PUT /posts/{post_id}",
	);
	if (postUpdateSchema.properties?.contents?.type !== "string") {
		throw new Error("PUT /posts/{post_id} contents must be a multipart string");
	}

	for (const [pathName, method] of [
		["/user/{user_id}", "delete"],
		["/posts/{post_id}", "delete"],
	]) {
		if (operation(document, pathName, method).responses?.["204"]?.content !== undefined) {
			throw new Error(`${method.toUpperCase()} ${pathName} 204 response must not declare content`);
		}
	}
}

try {
	const result = spawnSync(
		process.execPath,
		[chanfanaCli, "--output", outputName],
		{
			cwd: projectRoot,
			stdio: "inherit",
			encoding: "utf8",
			timeout: 180_000,
		},
	);
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`Chanfana schema generation exited with status ${result.status}`);
	}

	const document = JSON.parse(readFileSync(outputPath, "utf8"));
	const validation = await validate(
		"https://spec.openapis.org/oas/3.1/schema-base",
		document,
	);
	if (!validation.valid) {
		throw new Error("Document does not match the published OpenAPI 3.1 schema-base");
	}

	validateContractDescriptions(document);
	console.log(
		`Generated OpenAPI ${document.openapi} document is valid against the published OpenAPI 3.1 schema-base and request contract assertions.`,
	);
} catch (error) {
	fail(error instanceof Error ? error.message : String(error));
} finally {
	if (existsSync(outputPath)) unlinkSync(outputPath);
}
