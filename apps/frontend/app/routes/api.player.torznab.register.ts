import { MediaLot, MetadataDetailsDocument } from "@ryot/generated/graphql/backend/graphql";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { playerEpisodeSchema } from "~/lib/player/episode";
import { callPlayerService, getPlayerAccount, getPlayerServiceAvailable, isPlayerJson, playerJson, readPlayerJson } from "~/lib/player-service.server";
import { serverGqlService } from "~/lib/utilities.server";

const schema = z.object({
	metadataId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
	episode: playerEpisodeSchema,
	magnet: z.string().min(1).max(8192),
}).strict();

export async function action({ request }: ActionFunctionArgs) {
	if (!getPlayerServiceAvailable()) return new Response(null, { status: 404 });
	if (request.method !== "POST") return new Response(null, { status: 405 });
	const expected = request.headers.get("X-Ryot-Player-Owner");
	const account = expected && request.headers.get("origin") === new URL(request.url).origin ? await getPlayerAccount(request, expected) : null;
	if (!account) return playerJson({ error: "Your Ryot session has changed." }, 403);
	if (!isPlayerJson(request)) return new Response(null, { status: 415 });
	const body = await readPlayerJson(request, 16384);
	if (body.tooLarge) return new Response(null, { status: 413 });
	const input = schema.safeParse(body.value);
	if (!input.success) return new Response(null, { status: 400 });
	const result = await serverGqlService.request(MetadataDetailsDocument, { metadataId: input.data.metadataId }, account.headers).catch(() => null);
	const metadata = result?.metadataDetails.response;
	const episode = input.data.episode;
	const lots = { movie: MediaLot.Movie, show: MediaLot.Show, anime: MediaLot.Anime };
	if (!metadata || metadata.lot !== lots[episode.kind]) return new Response(null, { status: 404 });
	if (episode.kind === "show" && !metadata.showSpecifics?.seasons.some(season => season.seasonNumber === episode.season && season.episodes.some(item => item.episodeNumber === episode.episode))) return new Response(null, { status: 404 });
	if (episode.kind === "anime" && metadata.animeSpecifics?.episodes && episode.episode > metadata.animeSpecifics.episodes) return new Response(null, { status: 404 });
	const upstream = await callPlayerService(request, account.id, "/v1/torznab/register", {
		method: "POST", body: { magnet: input.data.magnet, metadataId: input.data.metadataId, ...episode },
	});
	if (!upstream.ok) return playerJson({ error: "This torrent is not supported." }, upstream.status === 422 ? 422 : 503);
	const data = z.object({ id: z.string().regex(/^b_[A-Za-z0-9_-]{1,128}$/) }).safeParse(await upstream.json().catch(() => null));
	return data.success ? playerJson(data.data) : playerJson({ error: "The service returned an invalid response." }, 502);
}
