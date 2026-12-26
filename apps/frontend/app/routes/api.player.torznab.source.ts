import {
	MediaLot,
	MetadataDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { playerEpisodeSchema } from "~/lib/player/episode";
import {
	callPlayerService,
	getPlayerAccount,
	getPlayerServiceAvailable,
	isPlayerJson,
	playerJson,
	readPlayerJson,
} from "~/lib/player-service.server";
import { serverGqlService } from "~/lib/utilities.server";

const inputSchema = z
	.object({
		metadataId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
		selectionId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
		episode: playerEpisodeSchema,
		fileId: z.number().int().min(0).max(2147483647),
	})
	.strict();
const resultSchema = z.object({ sourceId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), streamId: z.string().regex(/^t_[A-Za-z0-9_-]{32}$/) });

export async function action({ request }: ActionFunctionArgs) {
	if (!getPlayerServiceAvailable()) return new Response(null, { status: 404 });
	if (request.method !== "POST") return new Response(null, { status: 405 });
	const expected = request.headers.get("X-Ryot-Player-Owner");
	const account =
		expected && request.headers.get("origin") === new URL(request.url).origin
			? await getPlayerAccount(request, expected)
			: null;
	if (!account) return playerJson({ error: "Your Ryot session has changed." }, 403);
	if (!isPlayerJson(request)) return new Response(null, { status: 415 });
	const body = await readPlayerJson(request, 8192);
	if (body.tooLarge) return new Response(null, { status: 413 });
	const input = inputSchema.safeParse(body.value);
	if (!input.success) return new Response(null, { status: 400 });
	const result = await serverGqlService
		.request(
			MetadataDetailsDocument,
			{ metadataId: input.data.metadataId },
			account.headers,
		)
		.catch(() => null);
	const metadata = result?.metadataDetails.response;
	const episode = input.data.episode;
	const lots = {
		movie: MediaLot.Movie,
		show: MediaLot.Show,
		anime: MediaLot.Anime,
	};
	if (!metadata || metadata.lot !== lots[episode.kind])
		return new Response(null, { status: 404 });
	if (
		episode.kind === "show" &&
		!metadata.showSpecifics?.seasons.some(
			(season) =>
				season.seasonNumber === episode.season &&
				season.episodes.some((item) => item.episodeNumber === episode.episode),
		)
	)
		return new Response(null, { status: 404 });
	if (
		episode.kind === "anime" &&
		metadata.animeSpecifics?.episodes &&
		episode.episode > metadata.animeSpecifics.episodes
	)
		return new Response(null, { status: 404 });
	const upstream = await callPlayerService(
		request,
		account.id,
		"/v1/torznab/source",
		{
			method: "POST",
			body: { selectionId: input.data.selectionId, metadataId: input.data.metadataId, fileId: input.data.fileId, ...episode },
		},
	);
	if (!upstream.ok)
		return playerJson(
			{ error: "This torrent is unavailable or uses an unsupported format." },
			upstream.status === 404 ? 404 : upstream.status === 422 ? 422 : 503,
		);
	const parsed = resultSchema.safeParse(
		await upstream.json().catch(() => null),
	);
	return parsed.success
		? playerJson(parsed.data)
		: playerJson({ error: "The service returned an invalid response." }, 502);
}
