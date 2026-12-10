import { ActionIcon, Group, Image, Paper, Text } from "@mantine/core";
import { IconExternalLink } from "@tabler/icons-react";

export function MediaPosterOverlay(props: {
	label: string;
	providerImage?: string;
	providerLabel?: string;
	href?: string | null;
}) {
	return (
		<Paper
			px={10}
			top={0}
			left={0}
			right={0}
			pos="absolute"
			py={props.providerImage ? 4 : 10}
			style={{
				zIndex: 1,
				display: "flex",
				alignItems: "center",
				borderTopLeftRadius: "1rem",
				borderTopRightRadius: "1rem",
				justifyContent: "space-between",
				backgroundColor: "rgba(0, 0, 0, 0.75)",
			}}
		>
			<Text size="sm" fw="bold" c="blue">
				{props.label}
			</Text>
			<Group wrap="nowrap">
				{props.providerImage ? (
					<Image
						h={20}
						alt="Logo"
						fit="contain"
						src={`/provider-logos/${props.providerImage}`}
					/>
				) : props.providerLabel ? (
					<Text size="xs" c="white">
						{props.providerLabel}
					</Text>
				) : null}
				{props.href ? (
					<ActionIcon
						component="a"
						href={props.href}
						target="_blank"
						rel="noopener noreferrer"
						aria-label="Open external source"
					>
						<IconExternalLink size={18} />
					</ActionIcon>
				) : null}
			</Group>
		</Paper>
	);
}
