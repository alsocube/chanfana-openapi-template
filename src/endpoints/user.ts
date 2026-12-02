import { contentJson, OpenAPIRoute } from "chanfana";
import { z } from "zod";
import type { AppContext } from "../types";
import { hashPassword } from "../utils/password";
import { errorResponse } from "../utils/openapi";
import { normalizeUserRow } from "../utils/database";

const userIdSchema = z.coerce.number().int().positive();
const userResponseSchema = z.object({
	user_id: z.number().int(),
	username: z.string(),
	email: z.string(),
	access: z.string(),
});
const userFields = `
	user_id,
	username,
	email,
	access
`;
const createUserOpenApiSchema = {
	type: "object" as const,
	properties: {
		username: { type: "string" as const, minLength: 1, pattern: "\\S" },
		email: { type: "string" as const, format: "email" as const },
		password: { type: "string" as const, minLength: 1 },
		access: { type: "string" as const, minLength: 1 },
	},
	required: ["username", "email", "password", "access"],
	additionalProperties: false,
};
const createUserSchema = z
	.object({
		username: z.string().trim().min(1),
		email: z.string().email(),
		password: z.string().min(1),
		access: z.string().min(1),
	})
	.strict();
const updateUserOpenApiSchema = {
	type: "object" as const,
	properties: {
		username: { type: "string" as const, minLength: 1, pattern: "\\S" },
		email: { type: "string" as const, format: "email" as const },
		password: { type: "string" as const, minLength: 1 },
		access: { type: "string" as const, minLength: 1 },
	},
	additionalProperties: false,
	anyOf: [
		{ required: ["username"] },
		{ required: ["email"] },
		{ required: ["password"] },
		{ required: ["access"] },
	],
};
const updateUserSchema = z
	.object({
		username: z.string().trim().min(1).optional(),
		email: z.string().email().optional(),
		password: z.string().min(1).optional(),
		access: z.string().min(1).optional(),
	})
	.strict()
	.refine((value) => Object.values(value).some((field) => field !== undefined), {
		message: "At least one user field must be provided",
	});

function requestError(c: AppContext, status: 400 | 404, message: string) {
	return c.json(
		{
			success: false,
			errors: [{ code: status, message }],
		},
		status,
	);
}

function userIdError(c: AppContext) {
	return requestError(c, 400, "user_id must be a positive integer");
}

function notFound(c: AppContext) {
	return requestError(c, 404, "User not found");
}

function parseUserId(c: AppContext) {
	return userIdSchema.safeParse(c.req.param("user_id"));
}

export class ListUsersEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Users"],
		summary: "List users",
		operationId: "list-users",
		responses: {
			"200": {
				description: "Users without password or remember token",
				...contentJson(z.array(userResponseSchema)),
			},
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		c.header("Cache-Control", "no-store");
		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				`SELECT ${userFields} FROM public.cms_users`,
			);
			return rows.map(normalizeUserRow);
		} finally {
			await client.end();
		}
	}
}

export class GetUserEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Users"],
		summary: "Get a user",
		operationId: "get-user",
		request: {
			params: z.object({ user_id: userIdSchema }),
		},
		responses: {
			"200": {
				description: "User without password or remember token",
				...contentJson(userResponseSchema),
			},
			"400": errorResponse("Invalid user_id"),
			"404": errorResponse("User not found"),
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		c.header("Cache-Control", "no-store");
		const userId = parseUserId(c);
		if (!userId.success) {
			return userIdError(c);
		}

		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				`SELECT ${userFields} FROM public.cms_users WHERE user_id = $1`,
				[userId.data],
			);
			return rows[0] ? c.json(normalizeUserRow(rows[0]), 200) : notFound(c);
		} finally {
			await client.end();
		}
	}
}

export class CreateUserEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Users"],
		summary: "Create a user",
		operationId: "create-user",
		request: {
			body: {
				required: true,
				content: {
					"application/json": {
						schema: createUserOpenApiSchema,
					},
				},
			},
		},
		responses: {
			"201": {
				description: "User created without password or remember token",
				...contentJson(userResponseSchema),
			},
			"400": errorResponse("Invalid user fields"),
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		let requestBody: unknown;
		try {
			requestBody = await c.req.json();
		} catch {
			return requestError(c, 400, "Expected a JSON body");
		}

		const parsedUser = createUserSchema.safeParse(requestBody);
		if (!parsedUser.success) {
			return requestError(
				c,
				400,
				"username, email, password, and access are required",
			);
		}

		const password = await hashPassword(parsedUser.data.password);
		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				`
					INSERT INTO public.cms_users (username, email, password, access)
					VALUES ($1, $2, $3, $4)
					RETURNING ${userFields}
				`,
				[
					parsedUser.data.username,
					parsedUser.data.email,
					password,
					parsedUser.data.access,
				],
			);

			if (!rows[0]) {
				throw new Error("User insert did not return a created record");
			}
			return c.json(normalizeUserRow(rows[0]), 201);
		} finally {
			await client.end();
		}
	}
}

export class UpdateUserEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Users"],
		summary: "Update a user",
		operationId: "update-user",
		request: {
			params: z.object({ user_id: userIdSchema }),
			body: {
				required: true,
				content: {
					"application/json": {
						schema: updateUserOpenApiSchema,
					},
				},
			},
		},
		responses: {
			"200": {
				description: "User updated without password or remember token",
				...contentJson(userResponseSchema),
			},
			"400": errorResponse("Invalid user_id or user fields"),
			"404": errorResponse("User not found"),
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		const userId = parseUserId(c);
		if (!userId.success) {
			return userIdError(c);
		}

		let requestBody: unknown;
		try {
			requestBody = await c.req.json();
		} catch {
			return requestError(c, 400, "Expected a JSON body");
		}

		const parsedUser = updateUserSchema.safeParse(requestBody);
		if (!parsedUser.success) {
			return requestError(
				c,
				400,
				"Provide at least one valid username, email, password, or access field",
			);
		}

		const assignments: string[] = [];
		const values: unknown[] = [userId.data];
		const addAssignment = (column: string, value: unknown) => {
			values.push(value);
			assignments.push(`${column} = $${values.length}`);
		};

		if (parsedUser.data.username !== undefined) {
			addAssignment("username", parsedUser.data.username);
		}
		if (parsedUser.data.email !== undefined) {
			addAssignment("email", parsedUser.data.email);
		}
		if (parsedUser.data.password !== undefined) {
			addAssignment("password", await hashPassword(parsedUser.data.password));
		}
		if (parsedUser.data.access !== undefined) {
			addAssignment("access", parsedUser.data.access);
		}

		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				`
					UPDATE public.cms_users
					SET ${assignments.join(", ")}
					WHERE user_id = $1
					RETURNING ${userFields}
				`,
				values,
			);
			return rows[0] ? c.json(normalizeUserRow(rows[0]), 200) : notFound(c);
		} finally {
			await client.end();
		}
	}
}

export class DeleteUserEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Users"],
		summary: "Delete a user",
		operationId: "delete-user",
		request: {
			params: z.object({ user_id: userIdSchema }),
		},
		responses: {
			"204": { description: "User deleted" },
			"400": errorResponse("Invalid user_id"),
			"404": errorResponse("User not found"),
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		const userId = parseUserId(c);
		if (!userId.success) {
			return userIdError(c);
		}

		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				"DELETE FROM public.cms_users WHERE user_id = $1 RETURNING user_id",
				[userId.data],
			);
			return rows[0] ? new Response(null, { status: 204 }) : notFound(c);
		} finally {
			await client.end();
		}
	}
}
