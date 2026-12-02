import http from "k6/http";
import { check } from "k6";

const BASE_URL = (__ENV.K6_BASE_URL || "").replace(/\/+$/, "");
if (!/^https?:\/\/.+/.test(BASE_URL)) {
	throw new Error("Set K6_BASE_URL to an HTTP(S) test deployment before running this test.");
}

export const options = {
	stages: [
		{ duration: "30s", target: 5 },
		{ duration: "1m", target: 20 },
		{ duration: "30s", target: 0 },
	],
	thresholds: {
		checks: ["rate>0.99"],
		http_req_duration: ["p(95)<500"],
		http_req_failed: ["rate<0.01"],
	},
};

export default function () {
	const response = http.get(`${BASE_URL}/posts`, {
		tags: { name: "GET /posts" },
	});

	check(response, {
		"GET /posts returns 200": (res) => res.status === 200,
		"GET /posts returns a JSON array": (res) => {
			try {
				return Array.isArray(res.json());
			} catch {
				return false;
			}
		},
	});
}
