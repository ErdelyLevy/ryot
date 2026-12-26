import {
	MediaLot,
	MetadataDetailsDocument,
	UserDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import type { LoaderFunctionArgs } from "react-router";
import {
	getPlayerFixture,
	servePlayerFixture,
} from "~/lib/player-fixture.server";
import {
	getAuthorizationCookie,
	serverGqlService,
} from "~/lib/utilities.server";

export async function loader({ request, params }: LoaderFunctionArgs) {
	const metadataId = params.metadataId;
	if (!metadataId || !getPlayerFixture(metadataId))
		return new Response(null, { status: 404 });
	if (!getAuthorizationCookie(request))
		return new Response(null, { status: 401 });
	const data = await serverGqlService
		.authenticatedRequest(request, UserDetailsDocument)
		.catch(() => null);
	if (
		data?.userDetails.__typename !== "UserDetails" ||
		data.userDetails.isDisabled ||
		data.userDetails.accessLinkId
	)
		return new Response(null, { status: 403 });
	const metadata = await serverGqlService
		.authenticatedRequest(request, MetadataDetailsDocument, {
			metadataId,
		})
		.catch(() => null);
	if (
		!metadata ||
		![MediaLot.Movie, MediaLot.Show, MediaLot.Anime].includes(
			metadata.metadataDetails.response.lot,
		)
	)
		return new Response(null, { status: 404 });
	return servePlayerFixture(request, params.file);
}
