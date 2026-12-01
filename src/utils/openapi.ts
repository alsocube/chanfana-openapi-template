import { contentJson } from "chanfana";
import { z } from "zod";

const apiErrorSchema = z.object({
	success: z.literal(false),
	errors: z.array(
		z.object({
			code: z.number().int(),
			message: z.string(),
		}),
	),
});

export function errorResponse(description: string) {
	return {
		description,
		...contentJson(apiErrorSchema),
	};
}
