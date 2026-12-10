import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getAuthorizationCookie } from "~/lib/utilities.server";

const allowedRoutes = [
	/^virtual-collections(?:\/[a-zA-Z0-9_-]+)?$/,
	/^presets(?:\/[a-zA-Z0-9_-]+)?$/,
	/^history(?:\/[a-zA-Z0-9_-]+)?$/,
	/^settings$/,
	/^random(?:\/(?:begin|winner|commit|abort))?$/,
	/^items$/,
	/^meta$/,
	/^poster$/,
];

async function forwardWheelRequest(request: Request, path: string | undefined) {
	if (!path || !allowedRoutes.some((pattern) => pattern.test(path))) {
		return new Response("Not found", { status: 404 });
	}
	const token = getAuthorizationCookie(request);
	if (!token) return new Response("Unauthorized", { status: 401 });

	const sourceUrl = new URL(request.url);
	if (request.method !== "GET") {
		const origin = request.headers.get("origin");
		if (!origin || origin !== sourceUrl.origin) {
			return new Response("Forbidden", { status: 403 });
		}
	}

	const baseUrl = process.env.WHEEL_API_URL;
	if (!baseUrl) return new Response("Wheel unavailable", { status: 503 });
	const targetUrl = new URL(`/api/${path}`, baseUrl);
	targetUrl.search = sourceUrl.search;
	const headers = new Headers({ Authorization: `Bearer ${token}` });
	const contentType = request.headers.get("content-type");
	if (contentType) headers.set("content-type", contentType);

	try {
		const response = await fetch(targetUrl, {
			headers,
			method: request.method,
			redirect: "manual",
			body: request.method === "GET" ? undefined : await request.arrayBuffer(),
		});
		const responseHeaders = new Headers();
		for (const name of ["content-type", "cache-control"]) {
			const value = response.headers.get(name);
			if (value) responseHeaders.set(name, value);
		}
		return new Response(response.body, {
			status: response.status,
			headers: responseHeaders,
		});
	} catch {
		return new Response("Wheel unavailable", { status: 502 });
	}
}

export const loader = ({ request, params }: LoaderFunctionArgs) =>
	forwardWheelRequest(request, params["*"]);

export const action = ({ request, params }: ActionFunctionArgs) => {
	if (!["POST", "DELETE"].includes(request.method)) {
		return new Response("Method not allowed", { status: 405 });
	}
	return forwardWheelRequest(request, params["*"]);
};
