import { check } from "k6";

const METHODS = new Set(["get", "put", "post", "delete", "patch", "options", "head"]);
const REQUIRED_OPERATIONS = {
	"/login": ["post"],
	"/posts": ["get", "post"],
	"/posts/{post_id}": ["get", "put", "delete"],
	"/user": ["get", "post"],
	"/user/{user_id}": ["get", "put", "delete"],
	"/r2/metrics": ["get"],
	"/observability/query": ["post"],
};
const SCHEMA_TYPES = new Set([
	"array",
	"boolean",
	"integer",
	"null",
	"number",
	"object",
	"string",
]);

function isObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pointerValue(document, pointer) {
	if (!pointer.startsWith("#/")) {
		return undefined;
	}

	return pointer
		.slice(2)
		.split("/")
		.map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
		.reduce((value, key) => (value === undefined ? undefined : value[key]), document);
}

function validateSchemaDefinition(schema, document, location, issues, refs = new Set()) {
	if (!isObject(schema)) {
		issues.push(`${location} must be a schema object`);
		return;
	}

	if (typeof schema.$ref === "string") {
		if (!schema.$ref.startsWith("#/")) {
			issues.push(`${location} has a non-local or invalid $ref`);
		} else if (pointerValue(document, schema.$ref) === undefined) {
			issues.push(`${location} references missing schema ${schema.$ref}`);
		} else if (!refs.has(schema.$ref)) {
			const target = pointerValue(document, schema.$ref);
			const nextRefs = new Set(refs);
			nextRefs.add(schema.$ref);
			validateSchemaDefinition(target, document, schema.$ref, issues, nextRefs);
		}
	}

	if (schema.nullable !== undefined) {
		issues.push(`${location} uses nullable, which is not an OpenAPI 3.1 schema keyword`);
	}

	if (
		schema.type !== undefined &&
		!(typeof schema.type === "string" && SCHEMA_TYPES.has(schema.type)) &&
		!(
			Array.isArray(schema.type) &&
			schema.type.length > 0 &&
			schema.type.every((type) => SCHEMA_TYPES.has(type))
		)
	) {
		issues.push(`${location} has an invalid JSON Schema type`);
	}

	if (schema.properties !== undefined) {
		if (!isObject(schema.properties)) {
			issues.push(`${location}.properties must be an object`);
		} else {
			for (const [name, propertySchema] of Object.entries(schema.properties)) {
				validateSchemaDefinition(
					propertySchema,
					document,
					`${location}.properties.${name}`,
					issues,
					refs,
				);
			}
		}
	}

	if (schema.required !== undefined) {
		if (
			!Array.isArray(schema.required) ||
			!schema.required.every((name) => typeof name === "string")
		) {
			issues.push(`${location}.required must be an array of strings`);
		} else if (
			isObject(schema.properties) &&
			schema.required.some((name) => !Object.prototype.hasOwnProperty.call(schema.properties, name))
		) {
			issues.push(`${location}.required names a property not declared in properties`);
		}
	}

	if (schema.items !== undefined) {
		validateSchemaDefinition(schema.items, document, `${location}.items`, issues, refs);
	}

	if (isObject(schema.additionalProperties)) {
		validateSchemaDefinition(
			schema.additionalProperties,
			document,
			`${location}.additionalProperties`,
			issues,
			refs,
		);
	}

	for (const keyword of ["allOf", "anyOf", "oneOf"]) {
		if (schema[keyword] !== undefined) {
			if (!Array.isArray(schema[keyword]) || schema[keyword].length === 0) {
				issues.push(`${location}.${keyword} must be a non-empty array`);
			} else {
				schema[keyword].forEach((part, index) =>
					validateSchemaDefinition(
						part,
						document,
						`${location}.${keyword}[${index}]`,
						issues,
						refs,
					),
				);
			}
		}
	}
}

function validateMedia(content, document, location, issues) {
	if (!isObject(content) || Object.keys(content).length === 0) {
		issues.push(`${location} must define at least one media type`);
		return;
	}

	for (const [mediaType, media] of Object.entries(content)) {
		if (!isObject(media) || media.schema === undefined) {
			issues.push(`${location}.${mediaType} must declare a schema`);
			continue;
		}
		validateSchemaDefinition(
			media.schema,
			document,
			`${location}.${mediaType}.schema`,
			issues,
		);
	}
}

export function openApiDocumentIssues(document) {
	const issues = [];
	if (!isObject(document) || !/^3\.1\.\d+(?:[-+].*)?$/.test(document.openapi || "")) {
		return ["document must be an OpenAPI 3.1 object"];
	}
	if (
		!isObject(document.info) ||
		typeof document.info.title !== "string" ||
		!document.info.title ||
		typeof document.info.version !== "string" ||
		!document.info.version
	) {
		issues.push("info must include title and version");
	}
	if (!isObject(document.paths)) {
		issues.push("paths must be an object");
		return issues;
	}
	if (document.components !== undefined && !isObject(document.components)) {
		issues.push("components must be an object when present");
	}

	const operationIds = new Set();
	for (const [path, pathItem] of Object.entries(document.paths)) {
		if (!path.startsWith("/") || !isObject(pathItem)) {
			issues.push(`paths.${path} must be a valid path item`);
			continue;
		}

		for (const [method, operation] of Object.entries(pathItem)) {
			if (!METHODS.has(method)) {
				continue;
			}
			const location = `paths.${path}.${method}`;
			if (!isObject(operation) || !isObject(operation.responses)) {
				issues.push(`${location} must define responses`);
				continue;
			}
			if (typeof operation.operationId !== "string" || !operation.operationId) {
				issues.push(`${location} must define operationId`);
			} else if (operationIds.has(operation.operationId)) {
				issues.push(`${location} duplicates operationId ${operation.operationId}`);
			} else {
				operationIds.add(operation.operationId);
			}

			for (const [status, response] of Object.entries(operation.responses)) {
				const responseLocation = `${location}.responses.${status}`;
				if (status !== "default" && !/^[1-5][0-9]{2}$/.test(status)) {
					issues.push(`${responseLocation} has an invalid HTTP status key`);
				}
				if (!isObject(response) || typeof response.description !== "string") {
					issues.push(`${responseLocation} must define a description`);
					continue;
				}
				if (response.content !== undefined) {
					validateMedia(response.content, document, `${responseLocation}.content`, issues);
				}
			}

			if (operation.requestBody !== undefined) {
				if (!isObject(operation.requestBody)) {
					issues.push(`${location}.requestBody must be an object`);
				} else {
					validateMedia(
						operation.requestBody.content,
						document,
						`${location}.requestBody.content`,
						issues,
					);
				}
			}

			const parameters = [
				...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []),
				...(Array.isArray(operation.parameters) ? operation.parameters : []),
			];
			const declaredPathParams = new Set(
				parameters
					.filter((parameter) => parameter && parameter.in === "path")
					.map((parameter) => parameter.name),
			);
			for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) {
				if (!declaredPathParams.has(name)) {
					issues.push(`${location} does not declare path parameter ${name}`);
				}
				const parameter = parameters.find(
					(item) => item && item.in === "path" && item.name === name,
				);
				if (parameter && parameter.required !== true) {
					issues.push(`${location} path parameter ${name} must be required`);
				}
			}
			for (const parameter of parameters) {
				if (!isObject(parameter) || !isObject(parameter.schema)) {
					issues.push(`${location} has a parameter without a schema`);
					continue;
				}
				validateSchemaDefinition(
					parameter.schema,
					document,
					`${location}.parameters.${parameter.name}`,
					issues,
				);
			}
		}
	}

	const componentSchemas = document.components?.schemas;
	if (componentSchemas !== undefined) {
		if (!isObject(componentSchemas)) {
			issues.push("components.schemas must be an object");
		} else {
			for (const [name, schema] of Object.entries(componentSchemas)) {
				validateSchemaDefinition(
					schema,
					document,
					`components.schemas.${name}`,
					issues,
				);
			}
		}
	}

	for (const [path, methods] of Object.entries(REQUIRED_OPERATIONS)) {
		for (const method of methods) {
			if (!isObject(document.paths[path]?.[method])) {
				issues.push(`missing documented operation ${method.toUpperCase()} ${path}`);
			}
		}
	}

	return issues;
}

function schemaIssues(value, schema, document, path = "$", refs = new Set()) {
	if (!isObject(schema)) {
		return [`${path}: missing schema`];
	}

	if (typeof schema.$ref === "string") {
		if (!schema.$ref.startsWith("#/")) {
			return [`${path}: unsupported external reference ${schema.$ref}`];
		}
		const target = pointerValue(document, schema.$ref);
		if (!isObject(target)) {
			return [`${path}: unresolved reference ${schema.$ref}`];
		}
		if (refs.has(schema.$ref)) {
			return [];
		}
		const nextRefs = new Set(refs);
		nextRefs.add(schema.$ref);
		return schemaIssues(value, target, document, path, nextRefs);
	}

	const issues = [];
	const types = schema.type === undefined
		? []
		: Array.isArray(schema.type)
			? schema.type
			: [schema.type];
	const matchesType = (type) => {
		switch (type) {
			case "null":
				return value === null;
			case "array":
				return Array.isArray(value);
			case "object":
				return isObject(value);
			case "integer":
				return typeof value === "number" && Number.isInteger(value);
			case "number":
				return typeof value === "number" && Number.isFinite(value);
			case "boolean":
				return typeof value === "boolean";
			case "string":
				return typeof value === "string";
			default:
				return true;
		}
	};
	if (types.length && !types.some(matchesType)) {
		return [`${path}: expected ${types.join(" or ")}`];
	}
	if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
		issues.push(`${path}: value is not in enum`);
	}
	if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
		issues.push(`${path}: value does not match const`);
	}

	if (isObject(value)) {
		for (const name of schema.required || []) {
			if (!Object.prototype.hasOwnProperty.call(value, name)) {
				issues.push(`${path}.${name}: required property is missing`);
			}
		}
		for (const [name, propertySchema] of Object.entries(schema.properties || {})) {
			if (Object.prototype.hasOwnProperty.call(value, name)) {
				issues.push(
					...schemaIssues(value[name], propertySchema, document, `${path}.${name}`, refs),
				);
			}
		}
		for (const [name, propertyValue] of Object.entries(value)) {
			if (schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, name)) {
				continue;
			}
			if (schema.additionalProperties === false) {
				issues.push(`${path}.${name}: additional property is not allowed`);
			} else if (isObject(schema.additionalProperties)) {
				issues.push(
					...schemaIssues(
						propertyValue,
						schema.additionalProperties,
						document,
						`${path}.${name}`,
						refs,
					),
				);
			}
		}
	}

	if (Array.isArray(value) && schema.items) {
		value.forEach((item, index) =>
			issues.push(...schemaIssues(item, schema.items, document, `${path}[${index}]`, refs)),
		);
	}

	if (typeof value === "string") {
		if (schema.minLength !== undefined && value.length < schema.minLength) {
			issues.push(`${path}: string is shorter than minLength`);
		}
		if (schema.maxLength !== undefined && value.length > schema.maxLength) {
			issues.push(`${path}: string exceeds maxLength`);
		}
		if (schema.format === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
			issues.push(`${path}: invalid email format`);
		}
		if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) {
			issues.push(`${path}: invalid date-time format`);
		}
		if (schema.format === "uri" && !/^[a-z][a-z0-9+.-]*:\/\/[^/\s]+/i.test(value)) {
			issues.push(`${path}: invalid URI format`);
		}
	}

	if (typeof value === "number") {
		if (schema.minimum !== undefined && value < schema.minimum) {
			issues.push(`${path}: number is below minimum`);
		}
		if (schema.maximum !== undefined && value > schema.maximum) {
			issues.push(`${path}: number exceeds maximum`);
		}
		if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
			issues.push(`${path}: number is not greater than exclusiveMinimum`);
		}
		if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
			issues.push(`${path}: number is not less than exclusiveMaximum`);
		}
	}

	if (Array.isArray(schema.allOf)) {
		for (const part of schema.allOf) {
			issues.push(...schemaIssues(value, part, document, path, refs));
		}
	}
	for (const keyword of ["anyOf", "oneOf"]) {
		if (Array.isArray(schema[keyword])) {
			const matches = schema[keyword].filter(
				(part) => schemaIssues(value, part, document, path, refs).length === 0,
			).length;
			if (
				(keyword === "anyOf" && matches === 0) ||
				(keyword === "oneOf" && matches !== 1)
			) {
				issues.push(`${path}: value does not match ${keyword}`);
			}
		}
	}
	return issues;
}

function operationFor(document, path, method) {
	return document.paths[path]?.[method.toLowerCase()];
}

export function expectContractRequest(
	document,
	path,
	method,
	contentType,
	body,
	params,
	label,
) {
	const operation = operationFor(document, path, method);
	check(Boolean(operation), { [`${label} is documented`]: (value) => value });
	if (!operation) {
		throw new Error(`${label}: operation ${method.toUpperCase()} ${path} is missing from OpenAPI`);
	}

	const declaredParams = [
		...(document.paths[path].parameters || []),
		...(operation.parameters || []),
	].filter((parameter) => parameter.in === "path");
	for (const parameter of declaredParams) {
		const value = params?.[parameter.name];
		const issues = schemaIssues(value, parameter.schema, document, `$.${parameter.name}`);
		check(issues.length === 0, {
			[`${label} path parameter ${parameter.name} matches OpenAPI`]: (result) => result,
		});
		if (issues.length) {
			throw new Error(`${label}: ${issues.join("; ")}`);
		}
	}

	if (contentType) {
		const content = operation.requestBody?.content;
		const mediaType = contentType.split(";")[0].trim().toLowerCase();
		const media = content?.[mediaType];
		check(Boolean(media?.schema), {
			[`${label} request media type is documented`]: (value) => value,
		});
		if (!media?.schema) {
			throw new Error(`${label}: request content ${mediaType} is not documented`);
		}
		const issues = schemaIssues(body, media.schema, document, "$request");
		check(issues.length === 0, {
			[`${label} request body matches OpenAPI`]: (value) => value,
		});
		if (issues.length) {
			throw new Error(`${label}: ${issues.join("; ")}`);
		}
	} else if (operation.requestBody?.required) {
		throw new Error(`${label}: required OpenAPI request body was not provided`);
	}
}

function mediaTypeFor(content, contentType) {
	const normalized = contentType.split(";")[0].trim().toLowerCase();
	if (content[normalized]) {
		return normalized;
	}
	return Object.keys(content).find((type) => {
		const [expectedType, expectedSubtype] = type.toLowerCase().split("/");
		const [actualType, actualSubtype] = normalized.split("/");
		return (
			(expectedType === "*" || expectedType === actualType) &&
			(expectedSubtype === "*" || expectedSubtype === actualSubtype)
		);
	});
}

export function expectContractResponse(document, path, method, response, status, label) {
	const operation = operationFor(document, path, method);
	check(Boolean(operation), { [`${label} operation is documented`]: (value) => value });
	if (!operation) {
		throw new Error(`${label}: operation ${method.toUpperCase()} ${path} is missing from OpenAPI`);
	}

	const responseSpec = operation.responses?.[String(status)] || operation.responses?.default;
	check(Boolean(responseSpec), {
		[`${label} status ${status} is documented`]: (value) => value,
	});
	if (!responseSpec) {
		throw new Error(`${label}: status ${status} is not documented`);
	}

	check(response.status === status, {
		[`${label} returns ${status}`]: (value) => value,
	});
	if (response.status !== status) {
		throw new Error(`${label}: expected HTTP ${status}, received ${response.status}`);
	}

	const content = responseSpec.content || {};
	const responseBody = response.body === null ? "" : String(response.body || "");
	if (!responseBody) {
		check(Object.keys(content).length === 0, {
			[`${label} has no body for a bodyless response`]: (value) => value,
		});
		return undefined;
	}

	const contentType = response.headers["Content-Type"] || response.headers["content-type"] || "";
	const mediaType = mediaTypeFor(content, contentType);
	check(Boolean(mediaType), {
		[`${label} content type is documented`]: (value) => value,
	});
	if (!mediaType) {
		throw new Error(`${label}: response content type ${contentType || "(missing)"} is undocumented`);
	}

	let body;
	try {
		body = response.json();
	} catch {
		throw new Error(`${label}: response is not valid JSON`);
	}
	const issues = schemaIssues(body, content[mediaType].schema, document);
	check(issues.length === 0, {
		[`${label} response matches OpenAPI schema`]: (value) => value,
	});
	if (issues.length) {
		throw new Error(`${label}: ${issues.join("; ")}`);
	}
	return body;
}
