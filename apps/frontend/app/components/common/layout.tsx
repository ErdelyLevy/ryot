import { useAutoAnimate } from "@formkit/auto-animate/react";
import { Carousel } from "@mantine/carousel";
import {
	Box,
	Flex,
	Group,
	Image,
	Loader,
	Modal,
	SimpleGrid,
	Stack,
	Title,
} from "@mantine/core";
import type {
	EntityAssets,
	MediaLot,
	MediaSource,
} from "@ryot/generated/graphql/backend/graphql";
import { changeCase } from "@ryot/ts-utils";
import { type ReactNode, useState } from "react";
import { useFallbackImageUrl, useS3PresignedUrls } from "~/lib/shared/hooks";
import {
	getProviderSourceImage,
	getSurroundingElements,
} from "~/lib/shared/ui-utils";
import { useFullscreenImage } from "~/lib/state/general";
import classes from "~/styles/common.module.css";
import { MediaPosterOverlay } from "./media-poster-overlay";

export const ApplicationGrid = (props: {
	className?: string;
	children: ReactNode;
}) => {
	const [parent] = useAutoAnimate();

	return (
		<SimpleGrid
			ref={parent}
			spacing="sm"
			className={props.className}
			cols={{ base: 2, sm: 3, md: 5, "2xl": 8, "3xl": 9, "4xl": 11 }}
		>
			{props.children}
		</SimpleGrid>
	);
};

export const MediaDetailsLayout = (props: {
	title: string;
	children: ReactNode;
	assets: EntityAssets;
	extraImage?: string | null;
	isPartialStatusActive: boolean;
	externalLink: {
		lot?: MediaLot;
		source: MediaSource;
		href?: string | null;
	};
}) => {
	const fallbackImageUrl = useFallbackImageUrl();
	const [activeImageId, setActiveImageId] = useState(0);

	const s3PresignedUrls = useS3PresignedUrls(props.assets.s3Images);
	const images = [
		props.extraImage,
		...props.assets.remoteImages,
		...(s3PresignedUrls.data || []),
	].filter(Boolean);

	const providerImage = getProviderSourceImage(props.externalLink.source);

	return (
		<Flex direction={{ base: "column", md: "row" }} gap="lg">
			<Box
				pos="relative"
				id="images-container"
				className={classes.imagesContainer}
			>
				<MediaPosterOverlay
					label={changeCase(
						props.externalLink.lot || props.externalLink.source,
					)}
					providerImage={providerImage}
					href={props.externalLink.href}
				/>
				{images.length > 1 ? (
					<Carousel w="100%" onSlideChange={setActiveImageId}>
						{images.map((url, idx) => (
							<Carousel.Slide key={url} data-image-idx={idx}>
								{getSurroundingElements(images, activeImageId).includes(idx) ? (
									<Image src={url} radius="lg" />
								) : null}
							</Carousel.Slide>
						))}
					</Carousel>
				) : (
					<Box w="100%">
						<Image
							radius="lg"
							height={400}
							src={images[0]}
							fallbackSrc={fallbackImageUrl}
						/>
					</Box>
				)}
			</Box>
			<Stack id="details-container" style={{ flexGrow: 1 }}>
				<Group wrap="nowrap">
					{props.isPartialStatusActive ? <Loader size="sm" /> : null}
					<Title id="media-title">{props.title}</Title>
				</Group>
				{props.children}
			</Stack>
		</Flex>
	);
};

export const FullscreenImageModal = () => {
	const { fullscreenImage, setFullscreenImage } = useFullscreenImage();

	return (
		<Modal
			fullScreen
			zIndex={1000}
			opened={!!fullscreenImage}
			onClose={() => setFullscreenImage(null)}
		>
			{fullscreenImage && (
				<Image
					alt="Fullscreen image"
					src={fullscreenImage.src}
					style={{ maxWidth: "90vw", maxHeight: "90vh", objectFit: "contain" }}
				/>
			)}
		</Modal>
	);
};
