const HASH_SCHEME = "pbkdf2-sha256";
const HASH_ITERATIONS = 600_000;
const MIN_ACCEPTED_ITERATIONS = 100_000;
const MAX_ACCEPTED_ITERATIONS = 2_000_000;
const SALT_LENGTH = 16;
const HASH_LENGTH = 32;

const encoder = new TextEncoder();

function toHex(value: Uint8Array) {
	return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string) {
	const bytes = new Uint8Array(value.length / 2);
	for (let index = 0; index < bytes.length; index += 1) {
		bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
	}
	return bytes;
}

function parseHash(value: string) {
	const [scheme, iterationText, saltText, hashText, ...extra] = value.split("$");
	const iterations = Number(iterationText);
	if (
		scheme !== HASH_SCHEME ||
		extra.length > 0 ||
		!/^\d+$/.test(iterationText ?? "") ||
		!Number.isSafeInteger(iterations) ||
		iterations < MIN_ACCEPTED_ITERATIONS ||
		iterations > MAX_ACCEPTED_ITERATIONS ||
		!/^[0-9a-f]{32}$/i.test(saltText ?? "") ||
		!/^[0-9a-f]{64}$/i.test(hashText ?? "")
	) {
		return null;
	}

	return {
		iterations,
		salt: fromHex(saltText),
		hash: fromHex(hashText),
	};
}

async function deriveHash(password: string, salt: Uint8Array, iterations: number) {
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(password),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations },
		key,
		HASH_LENGTH * 8,
	);
	return new Uint8Array(bits);
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array) {
	let difference = left.length ^ right.length;
	const length = Math.max(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
	}
	return difference === 0;
}

export function isPasswordHash(value: string) {
	return value.startsWith(`${HASH_SCHEME}$`);
}

export async function hashPassword(password: string) {
	const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
	const hash = await deriveHash(password, salt, HASH_ITERATIONS);
	return `${HASH_SCHEME}$${HASH_ITERATIONS}$${toHex(salt)}$${toHex(hash)}`;
}

export async function verifyPassword(password: string, storedValue: string) {
	if (!isPasswordHash(storedValue)) {
		return constantTimeEqual(encoder.encode(password), encoder.encode(storedValue));
	}

	const parsed = parseHash(storedValue);
	if (!parsed) {
		return false;
	}

	const candidate = await deriveHash(password, parsed.salt, parsed.iterations);
	return constantTimeEqual(candidate, parsed.hash);
}
