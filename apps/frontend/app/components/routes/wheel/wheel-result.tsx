import {
	Anchor,
	Badge,
	Box,
	Group,
	Image,
	Stack,
	Text,
	Title,
} from "@mantine/core";
import { MediaLot, MediaSource } from "@ryot/generated/graphql/backend/graphql";
import { changeCase } from "@ryot/ts-utils";
import { useEffect, useState } from "react";
import { MediaPosterOverlay } from "~/components/common/media-poster-overlay";
import {
	useGetRandomMantineColor,
	useUserCollections,
	useUserDetails,
} from "~/lib/shared/hooks";
import { getProviderSourceImage } from "~/lib/shared/ui-utils";
import type { WheelItem } from "./api";
import { getFallbackPosterSrc } from "./glass-poster";

export type WheelResultProps = {
	item: WheelItem | null;
};

const emptyImage =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 240'%3E%3Crect width='160' height='240' fill='%23222832'/%3E%3Cpath d='M48 154l24-28 18 20 13-15 24 23H48zm11-52a9 9 0 1 0 0-18 9 9 0 0 0 0 18z' fill='%237f8998'/%3E%3C/svg%3E";

function displayValue(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (Array.isArray(value))
		return value
			.map((part) => displayValue(part))
			.filter(Boolean)
			.join(", ");
	return "";
}

function safeExternalHref(value: unknown): string | null {
	const href = displayValue(value);
	if (!href) return null;
	try {
		const url = new URL(href);
		return url.protocol === "http:" || url.protocol === "https:"
			? url.href
			: null;
	} catch {
		return null;
	}
}

function infoRow(label: string, value: unknown) {
	const text = displayValue(value);
	if (!text) return null;
	return (
		<Group key={label} align="flex-start" gap="xs" wrap="nowrap">
			<Text size="sm" fw={600} w={110} flex="none">
				{label}
			</Text>
			<Text size="sm" c="dimmed">
				{text}
			</Text>
		</Group>
	);
}

export function WheelResult(props: WheelResultProps) {
	const item = props.item;
	const userCollections = useUserCollections();
	const user = useUserDetails();
	const categoryName = displayValue(item?.category_name);
	const categoryColor = useGetRandomMantineColor(categoryName);
	const [fallback, setFallback] = useState("");
	useEffect(() => {
		setFallback(item ? getFallbackPosterSrc(item) : "");
	}, [item]);
	if (!item)
		return (
			<Stack align="center" justify="center" h="100%" mih={240}>
				<Text c="dimmed">The result will appear after a spin</Text>
			</Stack>
		);

	const title = displayValue(item.title) || displayValue(item.name) || "—";
	const mediaType = displayValue(item.media_type);
	const category = displayValue(item.category_name);
	const isVirtualCollection = item.__kind === "vc";
	const matchingCollections = isVirtualCollection
		? []
		: userCollections.filter(
				(collection) =>
					collection.name === category && collection.creator.id === user.id,
			);
	const collectionId =
		matchingCollections.length === 1 ? matchingCollections[0].id : null;
	const mediaHref = Object.values(MediaLot).some(
		(lot) => lot.toLowerCase() === mediaType.toLowerCase(),
	)
		? `/media/list/${encodeURIComponent(mediaType.toLowerCase())}`
		: null;
	const sourceUrl = safeExternalHref(item.source_url);
	const source = displayValue(
		isVirtualCollection ? item.source_label : item.source,
	);
	const provider = Object.values(MediaSource).find(
		(value) => value.toLowerCase() === source.toLowerCase(),
	);
	const providerImage = provider ? getProviderSourceImage(provider) : undefined;
	const ryotId = displayValue(item.meta_id) || displayValue(item.id);
	const ryotHref =
		!isVirtualCollection && ryotId
			? `/media/item/${encodeURIComponent(ryotId)}`
			: null;

	return (
		<Stack gap="md">
			<Title order={3}>
				{ryotHref ? (
					<Anchor href={ryotHref} inherit>
						{title}
					</Anchor>
				) : sourceUrl ? (
					<Anchor
						href={sourceUrl}
						target="_blank"
						rel="noopener noreferrer"
						inherit
					>
						{title}
					</Anchor>
				) : (
					title
				)}
			</Title>
			<Box maw={240} mx="auto" w="100%" pos="relative">
				<MediaPosterOverlay
					label={changeCase(mediaType || source)}
					providerImage={providerImage}
					providerLabel={
						!providerImage && isVirtualCollection ? source : undefined
					}
					href={sourceUrl}
				/>
				<Image
					src={displayValue(item.poster) || fallback || emptyImage}
					alt={title}
					fallbackSrc={fallback || emptyImage}
					radius="lg"
					fit="cover"
					w="100%"
					mah={360}
				/>
			</Box>
			{(mediaType || category) && (
				<Group gap="xs">
					{mediaType &&
						(mediaHref ? (
							<Badge
								component="a"
								href={mediaHref}
								variant="light"
								style={{ cursor: "pointer" }}
							>
								{mediaType}
							</Badge>
						) : (
							<Badge variant="light">{mediaType}</Badge>
						))}
					{category &&
						!isVirtualCollection &&
						(collectionId ? (
							<Badge
								component="a"
								href={`/collections/${encodeURIComponent(collectionId)}`}
								color={categoryColor}
								style={{ cursor: "pointer" }}
							>
								{category}
							</Badge>
						) : (
							<Badge color={categoryColor}>{category}</Badge>
						))}
				</Group>
			)}
			<Stack gap="xs">
				{infoRow("Year", item.publish_year)}
				{infoRow("Status", item.production_status)}
				{infoRow("Platforms", item.platforms)}
				{infoRow("Seasons", item.total_seasons)}
				{infoRow("Episodes", item.total_episodes || item.anime_episodes)}
				{infoRow("Pages", item.pages)}
				{infoRow("Description", item.description)}
			</Stack>
		</Stack>
	);
}
