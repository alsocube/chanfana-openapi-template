export function normalizeUserRow<T extends { user_id: unknown }>(
	row: T,
): Omit<T, "user_id"> & { user_id: number } {
	const userId =
		typeof row.user_id === "number" ||
		(typeof row.user_id === "string" && row.user_id.trim() !== "")
			? Number(row.user_id)
			: Number.NaN;
	if (!Number.isSafeInteger(userId)) {
		throw new Error("User ID is not a safe integer");
	}

	return { ...row, user_id: userId };
}
