import { Box, Group, Image, Stack, Text, UnstyledButton } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import classes from "~/styles/wheel.module.css";
import type { WheelItem } from "./api";
import { getFallbackPosterSrc } from "./glass-poster";

function posterSource(item: WheelItem) {
	const poster = typeof item.poster === "string" ? item.poster.trim() : "";
	if (!poster || poster.startsWith("/api/wheel/poster?")) return poster;
	if (poster.startsWith("/wheel/api/poster?"))
		return `/api/wheel/poster?${poster.split("?")[1]}`;
	try {
		const url = new URL(poster);
		return url.protocol === "https:" || url.protocol === "http:"
			? `/api/wheel/poster?u=${encodeURIComponent(url.href)}&w=256&fmt=webp`
			: "";
	} catch {
		return "";
	}
}

function Thumbnail(props: { item: WheelItem }) {
	const ref = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(false);
	const [failed, setFailed] = useState(false);
	const [fallback, setFallback] = useState("");
	const src = posterSource(props.item);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		if (typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const observer = new IntersectionObserver(
			([entry]) => {
				if (entry.isIntersecting) {
					setVisible(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "200px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (visible && (!src || failed))
			setFallback(getFallbackPosterSrc(props.item));
	}, [visible, src, failed, props.item]);
	return (
		<Box ref={ref} className={classes.rowPoster}>
			{visible && ((src && !failed) || fallback) ? (
				<Image
					src={src && !failed ? src : fallback}
					alt=""
					w="100%"
					h="100%"
					fit="cover"
					onError={() => setFailed(true)}
				/>
			) : null}
		</Box>
	);
}

export function WheelListRow(props: {
	item: WheelItem | null;
	title: string;
	chance: number | null;
	meta?: string;
	disabled?: boolean;
	onClick: () => void;
}) {
	const item = props.item ?? { id: "", title: props.title };
	const category =
		item.__kind === "vc" || item.__vc_id != null
			? item.title
			: typeof item.category_name === "string"
				? item.category_name
				: "";
	return (
		<UnstyledButton
			className={classes.listRow}
			onClick={props.onClick}
			disabled={props.disabled}
		>
			<Thumbnail item={item} />
			<Stack gap={2} className={classes.rowText}>
				<Text c="blue" fw={600} size="sm" lineClamp={2}>
					{props.title}
				</Text>
				<Group gap="xs" wrap="nowrap" className={classes.rowMeta}>
					{props.chance !== null && (
						<Text size="xs" component="span">
							{props.chance > 0 && props.chance < 0.0001
								? "<0.01%"
								: `${(props.chance * 100).toFixed(2)}%`}
						</Text>
					)}
					{category && (
						<Text size="xs" component="span" truncate>
							{category}
						</Text>
					)}
				</Group>
				{props.meta && (
					<Text size="xs" c="dimmed" lineClamp={1}>
						{props.meta}
					</Text>
				)}
			</Stack>
		</UnstyledButton>
	);
}
