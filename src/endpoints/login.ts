import { contentJson, OpenAPIRoute } from "chanfana";
import { z } from "zod";
import type { AppContext } from "../types";
import { hashPassword, isPasswordHash, verifyPassword } from "../utils/password";
import { errorResponse } from "../utils/openapi";
import { normalizeUserRow } from "../utils/database";

const loginRequestSchema = z.object({
	email: z.string().email().optional(),
	username: z.string().min(1).optional(),
	password: z.string().min(1),
}).refine((value) => value.email || value.username, {
	message: "email or username is required",
});

const loginRequestOpenApiSchema = {
	type: "object" as const,
	properties: {
		email: { type: "string" as const, format: "email" as const },
		username: { type: "string" as const, minLength: 1 },
		password: { type: "string" as const, minLength: 1 },
	},
	required: ["password"],
	anyOf: [{ required: ["email"] }, { required: ["username"] }],
};

const loginResponseSchema = z.object({
	user_id: z.number().int(),
	username: z.string(),
	email: z.string().email(),
	remember_token: z.string(),
	access: z.string(),
});

export class LoginEndpoint extends OpenAPIRoute {
	public schema = {
		tags: ["Authentication"],
		summary: "Log in",
		operationId: "login",
		request: {
			body: {
				required: true,
				content: {
					"application/json": {
						schema: loginRequestOpenApiSchema,
					},
				},
			},
		},
		responses: {
			"200": {
				description: "Authenticated user",
				...contentJson(loginResponseSchema),
			},
			"400": errorResponse("Invalid login request"),
			"401": errorResponse("Invalid credentials"),
			"500": errorResponse("Internal Server Error"),
		},
	};

	public async handle(c: AppContext) {
		let requestBody: unknown;
		try {
			requestBody = await c.req.json();
		} catch {
			return c.json(
				{
					success: false,
					errors: [{ code: 400, message: "Expected a JSON body" }],
				},
				400,
			);
		}

		const parsedRequest = loginRequestSchema.safeParse(requestBody);
		if (!parsedRequest.success) {
			return c.json(
				{
					success: false,
					errors: [{ code: 400, message: "email or username and password are required" }],
				},
				400,
			);
		}

		const identifier = parsedRequest.data.email ?? parsedRequest.data.username;
		const identifierColumn = parsedRequest.data.email ? "email" : "username";
		const { Client } = await import("pg");
		const client = new Client({
			connectionString: c.env.HYPERDRIVE.connectionString,
		});

		try {
			await client.connect();
			const { rows } = await client.query(
				`
					SELECT user_id, username, email, remember_token, access, password
					FROM public.cms_users
					WHERE ${identifierColumn} = $1
					LIMIT 1
				`,
				[identifier],
			);

			if (
				!rows[0] ||
				typeof rows[0].password !== "string" ||
				!(await verifyPassword(parsedRequest.data.password, rows[0].password))
			) {
				return c.json(
					{
						success: false,
						errors: [{ code: 401, message: "Invalid credentials" }],
					},
					401,
				);
			}

			const user = normalizeUserRow(rows[0]);
			if (!isPasswordHash(user.password)) {
				const hashedPassword = await hashPassword(parsedRequest.data.password);
				await client.query(
					"UPDATE public.cms_users SET password = $1 WHERE user_id = $2 AND password = $3",
					[hashedPassword, user.user_id, user.password],
				);
			}
			if (!user.remember_token) {
				user.remember_token = crypto.randomUUID();
				await client.query(
					"UPDATE public.cms_users SET remember_token = $1 WHERE user_id = $2",
					[user.remember_token, user.user_id],
				);
			}

			return c.json(
				{
					user_id: user.user_id,
					username: user.username,
					email: user.email,
					remember_token: user.remember_token,
					access: user.access,
				},
				200,
			);
		} finally {
			await client.end();
		}
	}
}
