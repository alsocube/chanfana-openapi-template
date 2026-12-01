export function normalizeIntegerId(value: unknown, field: string): number {
	const id =
		typeof value === "number" ||
		(typeof value === "string" && value.trim() !== "")
			? Number(value)
			: Number.NaN;
	if (!Number.isSafeInteger(id)) {
		throw new Error(`${field} is not a safe integer`);
	}

	return id;
}

export function normalizeUserRow<T extends { user_id: unknown }>(
	row: T,
): Omit<T, "user_id"> & { user_id: number } {
	return { ...row, user_id: normalizeIntegerId(row.user_id, "User ID") };
}
