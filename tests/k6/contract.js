import http from "k6/http";
import { check, group } from "k6";
import encoding from "k6/encoding";
import {
	expectContractRequest,
	expectContractResponse,
	openApiDocumentIssues,
} from "./openapi.js";

const BASE_URL = (__ENV.K6_BASE_URL || "").replace(/\/+$/, "");
if (!BASE_URL) {
	throw new Error("Set K6_BASE_URL to a dedicated test deployment before running this test.");
}

const TEST_PNG = encoding.b64decode(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=",
	"std",
);

export const options = {
	thresholds: {
		checks: ["rate==1"],
		http_req_failed: ["rate==0"],
	},
};

http.setResponseCallback(http.expectedStatuses(200, 201, 204, 404));

export function setup() {
	const response = http.get(`${BASE_URL}/openapi.json`);
	if (response.status !== 200) {
		throw new Error(`GET /openapi.json returned HTTP ${response.status}`);
	}

	let document;
	try {
		document = response.json();
	} catch {
		throw new Error("GET /openapi.json did not return valid JSON");
	}

	const issues = openApiDocumentIssues(document);
	if (issues.length) {
		throw new Error(`Invalid OpenAPI 3.1 document: ${issues.join("; ")}`);
	}
	return document;
}

function request(document, method, route, url, status, label, options = {}) {
	const contentType = options.contentType;
	expectContractRequest(
		document,
		route,
		method,
		contentType,
		options.contractBody,
		options.pathParams,
		label,
	);

	const headers = options.headers || {};
	if (contentType && contentType === "application/json") {
		headers["Content-Type"] = contentType;
	}
	const response = http.request(
		method,
		`${BASE_URL}${url}`,
		options.payload,
		{ headers },
	);
	return expectContractResponse(document, route, method, response, status, label);
}

function listIdForCleanup(path, matches, idField, label) {
	try {
		const response = http.get(`${BASE_URL}${path}`);
		if (response.status !== 200) {
			check(false, { [label]: () => false });
			return null;
		}
		const rows = response.json();
		if (!Array.isArray(rows)) {
			check(false, { [label]: () => false });
			return null;
		}
		const match = rows.find(matches);
		return match && Number.isInteger(Number(match[idField]))
			? Number(match[idField])
			: null;
	} catch (error) {
		console.error(`${label}: ${error}`);
		check(false, { [label]: () => false });
		return null;
	}
}

function cleanupDelete(path, id, label) {
	try {
		const response = http.del(`${BASE_URL}${path}/${id}`);
		check(response.status === 204 || response.status === 404, {
			[label]: (valid) => valid,
		});
	} catch (error) {
		console.error(`${label}: ${error}`);
		check(false, { [label]: () => false });
	}
}

function runCrudContract(document) {
	const unique = `${Date.now().toString(36)}-${__VU}-${__ITER}-${Math.random()
		.toString(36)
		.slice(2, 8)}`;
	const username = `k6-${unique}`;
	const updatedUsername = `k6-updated-${unique}`;
	const email = `k6-${unique}@example.com`;
	const postTitle = `k6-contract-${unique}`;
	const updatedTitle = `k6-updated-${unique}`;
	const displayName = `k6-contract-${unique}`;
	const password = `k6-password-${unique}`;
	let userId = null;
	let postId = null;
	let userMayExist = false;
	let postMayExist = false;
	let userDeleted = false;
	let postDeleted = false;

	try {
		group("User contract", () => {
			const createUser = {
				username,
				email,
				password,
				access: "k6-test",
			};
			userMayExist = true;
			const createdUser = request(
				document,
				"POST",
				"/user",
				"/user",
				201,
				"POST /user",
				{
					contentType: "application/json",
					contractBody: createUser,
					payload: JSON.stringify(createUser),
				},
			);
			userId = createdUser.user_id;
			check(createdUser.username === username, {
				"Created user has requested username": (value) => value,
			});

			request(
				document,
				"GET",
				"/user/{user_id}",
				`/user/${userId}`,
				200,
				"GET /user/{user_id}",
				{ pathParams: { user_id: userId } },
			);

			const users = request(
				document,
				"GET",
				"/user",
				"/user",
				200,
				"GET /user",
			);
			check(
				Array.isArray(users) && users.some((user) => user.user_id === userId),
				{ "GET /user includes the created user": (value) => value },
			);

			const userUpdate = { username: updatedUsername };
			const updatedUser = request(
				document,
				"PUT",
				"/user/{user_id}",
				`/user/${userId}`,
				200,
				"PUT /user/{user_id}",
				{
					contentType: "application/json",
					contractBody: userUpdate,
					payload: JSON.stringify(userUpdate),
					pathParams: { user_id: userId },
				},
			);
			check(updatedUser.username === updatedUsername, {
				"Updated user returns the new username": (value) => value,
			});
			const readUpdatedUser = request(
				document,
				"GET",
				"/user/{user_id}",
				`/user/${userId}`,
				200,
				"GET updated /user/{user_id}",
				{ pathParams: { user_id: userId } },
			);
			check(readUpdatedUser.username === updatedUsername, {
				"GET /user/{user_id} returns the updated username": (value) => value,
			});

			const loginBody = { username: updatedUsername, password };
			const login = request(
				document,
				"POST",
				"/login",
				"/login",
				200,
				"POST /login",
				{
					contentType: "application/json",
					contractBody: loginBody,
					payload: JSON.stringify(loginBody),
				},
			);
			check(
				login.user_id === userId &&
					login.username === updatedUsername &&
					login.email === email &&
					typeof login.remember_token === "string",
				{ "Login returns the authenticated user": (value) => value },
			);

			request(
				document,
				"DELETE",
				"/user/{user_id}",
				`/user/${userId}`,
				204,
				"DELETE /user/{user_id}",
				{ pathParams: { user_id: userId } },
			);
			// userDeleted = true;
			// request(
			// 	document,
			// 	"GET",
			// 	"/user/{user_id}",
			// 	`/user/${userId}`,
			// 	404,
			// 	"GET deleted /user/{user_id}",
			// 	{ pathParams: { user_id: userId } },
			// );
		});

		group("Post contract", () => {
			const postForm = {
				display_name: displayName,
				title: postTitle,
				contents: "Created by the k6 API contract test",
				file: http.file(TEST_PNG, "contract.png", "image/png"),
			};
			postMayExist = true;
			const createdPost = request(
				document,
				"POST",
				"/posts",
				"/posts",
				201,
				"POST /posts",
				{
					contentType: "multipart/form-data",
					contractBody: { ...postForm, file: "binary" },
					payload: postForm,
				},
			);
			postId = Number(createdPost.post_id);
			check(createdPost.title === postTitle, {
				"Created post has requested title": (value) => value,
			});

			request(
				document,
				"GET",
				"/posts/{post_id}",
				`/posts/${postId}`,
				200,
				"GET /posts/{post_id}",
				{ pathParams: { post_id: postId } },
			);

			const posts = request(
				document,
				"GET",
				"/posts",
				"/posts",
				200,
				"GET /posts",
			);
			check(
				Array.isArray(posts) &&
					posts.some((post) => Number(post.post_id) === postId),
				{ "GET /posts includes the created post": (value) => value },
			);

			const updateForm = {
				title: updatedTitle,
				contents: "Updated by the k6 API contract test",
				file: http.file(TEST_PNG, "replacement.png", "image/png"),
			};
			const updatedPost = request(
				document,
				"PUT",
				"/posts/{post_id}",
				`/posts/${postId}`,
				200,
				"PUT /posts/{post_id}",
				{
					contentType: "multipart/form-data",
					contractBody: { ...updateForm, file: "binary" },
					payload: updateForm,
					pathParams: { post_id: postId },
				},
			);
			check(
				updatedPost.title === updatedTitle &&
					updatedPost.contents === "Updated by the k6 API contract test",
				{ "Updated post returns changed fields": (value) => value },
			);
			const readUpdatedPost = request(
				document,
				"GET",
				"/posts/{post_id}",
				`/posts/${postId}`,
				200,
				"GET updated /posts/{post_id}",
				{ pathParams: { post_id: postId } },
			);
			check(
				readUpdatedPost.title === updatedTitle &&
					readUpdatedPost.contents ===
						"Updated by the k6 API contract test",
				{ "GET /posts/{post_id} returns updated fields": (value) => value },
			);

			request(
				document,
				"DELETE",
				"/posts/{post_id}",
				`/posts/${postId}`,
				204,
				"DELETE /posts/{post_id}",
				{ pathParams: { post_id: postId } },
			);
			postDeleted = true;
			request(
				document,
				"GET",
				"/posts/{post_id}",
				`/posts/${postId}`,
				404,
				"GET deleted /posts/{post_id}",
				{ pathParams: { post_id: postId } },
			);
		});
	} finally {
		if (postMayExist && postId === null) {
			postId = listIdForCleanup(
				"/posts",
				(post) =>
					post.title === postTitle && post.display_name === displayName,
				"post_id",
				"Find created post for cleanup",
			);
		}
		if (postId !== null && !postDeleted) {
			cleanupDelete("/posts", postId, "Clean up created post");
		}

		if (userMayExist && userId === null) {
			userId = listIdForCleanup(
				"/user",
				(user) => user.username === username,
				"user_id",
				"Find created user for cleanup",
			);
		}
		if (userId !== null && !userDeleted) {
			cleanupDelete("/user", userId, "Clean up created user");
		}
	}
}

export default function (document) {
	group("R2 metrics contract", () => {
		const metrics = request(
			document,
			"GET",
			"/r2/metrics",
			"/r2/metrics",
			200,
			"GET /r2/metrics",
		);
		check(metrics.success === true, {
			"R2 metrics reports success": (value) => value,
		});
	});

	runCrudContract(document);
}
