import {
	BackendError,
	PlayerPlaybackCheckpointDocument,
	RecordPlayerPlaybackDocument,
	RecoverPlayerPlaybackDocument,
	StartPlayerPlaybackDocument,
	UserDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { ClientError } from "graphql-request";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { playerEpisodeSchema } from "~/lib/player/episode";
import { getPlayerFixture } from "~/lib/player-fixture.server";
import { callPlayerService } from "~/lib/player-service.server";
import {
	getAuthorizationCookie,
	serverGqlService,
} from "~/lib/utilities.server";

const ownerId = z.string().min(1).max(128);
const sessionId = z.string().regex(/^[A-Za-z0-9-]{16,64}$/);
const milliseconds = z.number().int().min(0).max(604_800_000);
const sequence = z.number().int().min(1).max(2_147_483_647);
const source = {
	sourceId: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/),
	streamId: z
		.string()
		.regex(/^[A-Za-z0-9_-]{1,128}$/)
		.optional(),
};
const playbackRequest = z.discriminatedUnion("operation", [
	z.object({
		operation: z.literal("read"),
		ownerId,
		episode: playerEpisodeSchema,
		...source,
	}),
	z.object({
		operation: z.literal("recover"),
		ownerId,
		episode: playerEpisodeSchema,
		...source,
		sessionId,
	}),
	z.object({
		operation: z.literal("start"),
		ownerId,
		episode: playerEpisodeSchema,
		...source,
		sessionId,
		takeOver: z.boolean().optional(),
		restart: z.boolean().optional(),
	}),
	z.object({
		operation: z.literal("record"),
		ownerId,
		episode: playerEpisodeSchema,
		...source,
		sessionId,
		seenId: z.string().min(1).max(128),
		leaseVersion: sequence,
		sequence,
		positionMs: milliseconds,
		durationMs: milliseconds.min(1),
		watchedRanges: z
			.array(z.object({ startMs: milliseconds, endMs: milliseconds }))
			.max(4096),
		release: z.boolean().optional(),
	}),
]);

const reply = (value: object, status = 200) =>
	Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

const maxBodyBytes = 256 * 1024;
async function readJsonBody(request: Request) {
	const reader = request.body?.getReader();
	if (!reader) return { value: null, tooLarge: false };
	const decoder = new TextDecoder();
	let size = 0;
	let text = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBodyBytes) {
				await reader.cancel();
				return { value: null, tooLarge: true };
			}
			text += decoder.decode(value, { stream: true });
		}
		return {
			value: JSON.parse(text + decoder.decode()) as unknown,
			tooLarge: false,
		};
	} catch {
		return { value: null, tooLarge: false };
	} finally {
		reader.releaseLock();
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	const metadataId = params.metadataId;
	if (!metadataId) return reply({ error: "This source is unavailable." }, 404);
	if (request.method !== "POST")
		return reply({ error: "This method is not supported." }, 405);

	const cookie = getAuthorizationCookie(request);
	if (!cookie || request.headers.get("origin") !== new URL(request.url).origin)
		return reply({ error: "Your Ryot session is unavailable." }, 403);

	if (
		request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
		"application/json"
	)
		return reply({ error: "A JSON request is required." }, 415);
	const body = await readJsonBody(request);
	if (body.tooLarge)
		return reply({ error: "The player request is too large." }, 413);
	const parsed = playbackRequest.safeParse(body.value);
	if (!parsed.success)
		return reply({ error: "Invalid player request." }, 400);
	const input = parsed.data;
	const headers = { Authorization: `Bearer ${cookie}` };
	try {
		const { userDetails } = await serverGqlService.request(
			UserDetailsDocument,
			undefined,
			headers,
		);
		if (
			userDetails.__typename !== "UserDetails" ||
			userDetails.id !== input.ownerId ||
			userDetails.isDisabled ||
			userDetails.accessLinkId
		)
			return reply({ error: "Your session has changed. Reopen the player." }, 403);

		if (input.streamId) {
			const upstream = await callPlayerService(
				request,
				userDetails.id,
				"/v1/validate-source",
				{
					method: "POST",
					body: {
						metadataId,
						streamId: input.streamId,
						sourceId: input.sourceId,
						...input.episode,
					},
				},
			);
			if (upstream.status >= 500)
				return reply({ error: "The player service is temporarily unavailable." }, 503);
			const source = upstream.ok
				? await upstream.json().catch(() => null)
				: null;
			if (source?.valid !== true)
				return reply(
					{ error: "This source has expired or is unavailable. Select it again." },
					403,
				);
		} else if (getPlayerFixture(metadataId)?.id !== input.sourceId) {
			return reply({ error: "The test source is unavailable." }, 404);
		}

		const key = {
			metadataId,
			sourceId: input.sourceId,
			...(input.episode.kind === "show" && {
				showSeasonNumber: input.episode.season,
				showEpisodeNumber: input.episode.episode,
			}),
			...(input.episode.kind === "anime" && {
				animeEpisodeNumber: input.episode.episode,
			}),
		};
		switch (input.operation) {
			case "read": {
				const result = await serverGqlService.request(
					PlayerPlaybackCheckpointDocument,
					{ key },
					headers,
				);
				return reply({ checkpoint: result.playerPlaybackCheckpoint });
			}
			case "start": {
				const result = await serverGqlService.request(
					StartPlayerPlaybackDocument,
					{
						input: {
							key,
							sessionId: input.sessionId,
							takeOver: input.takeOver,
							restart: input.restart,
						},
					},
					headers,
				);
				return reply({ claim: result.startPlayerPlayback });
			}
			case "recover": {
				const result = await serverGqlService.request(
					RecoverPlayerPlaybackDocument,
					{ key, sessionId: input.sessionId },
					headers,
				);
				return reply({ checkpoint: result.recoverPlayerPlayback });
			}
			case "record": {
				const result = await serverGqlService.request(
					RecordPlayerPlaybackDocument,
					{
						input: {
							key,
							seenId: input.seenId,
							sessionId: input.sessionId,
							leaseVersion: input.leaseVersion,
							sequence: input.sequence,
							positionMs: input.positionMs,
							durationMs: input.durationMs,
							watchedRanges: input.watchedRanges,
							release: input.release,
						},
					},
					headers,
				);
				return reply({ checkpoint: result.recordPlayerPlayback });
			}
		}
	} catch (error) {
		if (!(error instanceof ClientError) || error.response.status >= 500)
			return reply({ error: "Ryot is temporarily unavailable." }, 503);
		if (
			[401, 403].includes(error.response.status) ||
			error.response.errors?.some(
				({ message }) =>
					message === BackendError.NoSessionId ||
					message === BackendError.SessionExpired,
			)
		)
			return reply({ error: "Your session has changed. Reopen the player." }, 403);
		if (input.operation === "read" || input.operation === "recover")
			return reply({ error: "Could not retrieve the playback position." }, 409);
		return reply({ error: "Ryot rejected the playback update." }, 409);
	}
}
