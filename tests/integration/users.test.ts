import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	hashPassword,
	isPasswordHash,
	verifyPassword,
} from "../../src/utils/password";
import { normalizeUserRow } from "../../src/utils/user";

describe("user response normalization", () => {
	it("returns PostgreSQL string IDs as JSON-number-compatible integers", () => {
		expect(
			normalizeUserRow({
				user_id: "123",
				username: "test-user",
				email: "test@example.com",
				access: "user",
			}),
		).toEqual({
			user_id: 123,
			username: "test-user",
			email: "test@example.com",
			access: "user",
		});
	});

	it("rejects IDs that cannot be represented safely as integers", () => {
		expect(() =>
			normalizeUserRow({ user_id: "9007199254740992" }),
		).toThrow("User ID is not a safe integer");
	});
});

describe("password hashing", () => {
	it("hashes new passwords and verifies the encoded hash", async () => {
		const passwordHash = await hashPassword("test-password");

		expect(isPasswordHash(passwordHash)).toBe(true);
		expect(Number(passwordHash.split("$")[1])).toBeLessThanOrEqual(100_000);
		expect(passwordHash).not.toContain("test-password");
		expect(await verifyPassword("test-password", passwordHash)).toBe(true);
		expect(await verifyPassword("wrong-password", passwordHash)).toBe(false);
	});

	it("verifies legacy plaintext passwords so login can upgrade them", async () => {
		expect(isPasswordHash("legacy-password")).toBe(false);
		expect(await verifyPassword("legacy-password", "legacy-password")).toBe(true);
		expect(await verifyPassword("wrong-password", "legacy-password")).toBe(false);
	});
});

describe("/user request validation", () => {
	it("requires valid fields when creating a user", async () => {
		const response = await SELF.fetch("http://local.test/user", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ username: "test-user" }),
		});

		expect(response.status).toBe(400);
	});

	it("rejects invalid user IDs before accessing PostgreSQL", async () => {
		const response = await SELF.fetch("http://local.test/user/not-an-id", {
			method: "GET",
		});

		expect(response.status).toBe(400);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
	});

	it("requires at least one editable field for updates", async () => {
		const response = await SELF.fetch("http://local.test/user/1", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({}),
		});

		expect(response.status).toBe(400);
	});
});
