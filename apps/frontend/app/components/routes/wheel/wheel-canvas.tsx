import { ActionIcon, useComputedColorScheme } from "@mantine/core";
import { IconPlayerPlayFilled } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import type { WheelItem } from "./api";
import { getFallbackPosterSrc } from "./glass-poster";
import {
	findWheelItemAtPoint,
	getWheelItemKey,
	getWheelPosterBounds,
	getWheelSectorWeights,
} from "./wheel-geometry";

export type WheelCanvasProps = {
	items: WheelItem[];
	rotation: number;
	width?: number;
	height?: number;
	className?: string;
	onSelect?: (item: WheelItem) => void;
	onRoll?: () => void;
	disabled?: boolean;
};

type CachedPoster = {
	image: HTMLImageElement;
	status: "loading" | "loaded" | "error";
	listeners: Set<() => void>;
};

const posterCache = new Map<string, CachedPoster>();

export function WheelCanvas(props: WheelCanvasProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const colorScheme = useComputedColorScheme("dark");
	const [hover, setHover] = useState<{
		items: WheelItem[];
		key: string;
	} | null>(null);
	const [selected, setSelected] = useState<{
		items: WheelItem[];
		key: string;
	} | null>(null);
	const [keyboard, setKeyboard] = useState<{
		items: WheelItem[];
		index: number;
	} | null>(null);
	const hoverKey =
		!props.disabled && hover?.items === props.items ? hover.key : null;
	const selectedKey =
		!props.disabled && selected?.items === props.items ? selected.key : null;

	function hitTest(clientX: number, clientY: number) {
		const canvas = canvasRef.current;
		if (!canvas || props.disabled || !props.items.length) return null;
		const rect = canvas.getBoundingClientRect();
		return findWheelItemAtPoint(
			props.items,
			props.rotation,
			rect.width,
			rect.height,
			clientX - rect.left,
			clientY - rect.top,
		);
	}

	useEffect(() => {
		const canvas = canvasRef.current;
		const context = canvas?.getContext("2d");
		if (!canvas || !context) return;

		let disposed = false;
		const subscriptions = new Set<CachedPoster>();
		const redraw = () => {
			if (disposed) return;
			const accentColor =
				getComputedStyle(canvas)
					.getPropertyValue("--mantine-color-blue-filled")
					.trim() || "#228be6";
			const rect = canvas.getBoundingClientRect();
			const dpr = window.devicePixelRatio || 1;
			const pixelWidth = Math.max(1, Math.round(rect.width * dpr));
			const pixelHeight = Math.max(1, Math.round(rect.height * dpr));
			if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
				canvas.width = pixelWidth;
				canvas.height = pixelHeight;
			}
			context.setTransform(dpr, 0, 0, dpr, 0, 0);
			context.clearRect(0, 0, rect.width, rect.height);

			const radius = Math.max(0, Math.min(rect.width, rect.height) / 2 - 10);
			if (!props.items.length || radius <= 0) return;
			const centerX = rect.width / 2;
			const centerY = rect.height / 2;
			const weights = getWheelSectorWeights(props.items);
			const totalWeight = weights.reduce((sum, value) => sum + value, 0);
			const lastVisibleIndex = weights.reduce(
				(last, weight, index) => (weight > 0 ? index : last),
				-1,
			);
			let angle = -Math.PI / 2 + props.rotation;

			props.items.forEach((item, index) => {
				if (!weights[index]) return;
				const start = angle;
				angle += (weights[index] / totalWeight) * Math.PI * 2;
				const end =
					index === lastVisibleIndex
						? -Math.PI / 2 + props.rotation + Math.PI * 2
						: angle;

				context.beginPath();
				context.moveTo(centerX, centerY);
				context.arc(centerX, centerY, radius, start, end);
				context.closePath();
				context.fillStyle =
					index % 2 ? "rgba(0, 0, 0, 0.18)" : "rgba(255, 255, 255, 0.06)";
				context.fill();
				context.strokeStyle = "rgba(255, 255, 255, 0.12)";
				context.lineWidth = 1;
				context.stroke();

				context.save();
				const middle = (start + end) / 2;
				context.translate(centerX, centerY);
				context.rotate(middle + Math.PI / 2);
				const bounds = getWheelPosterBounds(radius, end - start);
				context.beginPath();
				context.moveTo(0, 0);
				context.arc(
					0,
					0,
					radius,
					-Math.PI / 2 - (end - start) / 2,
					-Math.PI / 2 + (end - start) / 2,
				);
				context.closePath();
				context.clip();
				context.fillStyle = "rgba(255, 255, 255, 0.08)";
				context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);

				const originalUrl = item.poster?.trim();
				const posterUrl =
					originalUrl && posterCache.get(originalUrl)?.status !== "error"
						? originalUrl
						: getFallbackPosterSrc(item);
				if (posterUrl) {
					let cached = posterCache.get(posterUrl);
					if (!cached) {
						const image = new Image();
						const entry: CachedPoster = {
							image,
							status: "loading",
							listeners: new Set(),
						};
						cached = entry;
						posterCache.set(posterUrl, entry);
						image.decoding = "async";
						image.onload = () => {
							entry.status = "loaded";
							for (const listener of entry.listeners) listener();
							entry.listeners.clear();
						};
						image.onerror = () => {
							entry.status = "error";
							for (const listener of entry.listeners) listener();
							entry.listeners.clear();
						};
						image.src = posterUrl;
					}
					if (cached.status === "loading") {
						cached.listeners.add(redraw);
						subscriptions.add(cached);
					}
					if (cached.status === "loaded") {
						const image = cached.image;
						const scale = Math.max(
							bounds.width / image.naturalWidth,
							bounds.height / image.naturalHeight,
						);
						const sourceWidth = bounds.width / scale;
						const sourceHeight = bounds.height / scale;
						context.drawImage(
							image,
							(image.naturalWidth - sourceWidth) / 2,
							(image.naturalHeight - sourceHeight) / 2,
							sourceWidth,
							sourceHeight,
							bounds.x,
							bounds.y,
							bounds.width,
							bounds.height,
						);
					}
				}
				context.restore();

				const key = getWheelItemKey(item);
				const isHovered = key === hoverKey;
				const isSelected = key === selectedKey;
				if (isHovered || isSelected) {
					context.save();
					context.beginPath();
					context.moveTo(centerX, centerY);
					context.arc(centerX, centerY, radius, start, end);
					context.closePath();
					if (isHovered) {
						context.fillStyle = "rgba(255, 255, 255, 0.12)";
						context.fill();
					}
					context.strokeStyle = accentColor;
					context.lineWidth = isSelected ? 2 : 1.5;
					if (isSelected) {
						context.shadowColor = accentColor;
						context.shadowBlur = 10;
					}
					context.stroke();
					context.restore();
				}
			});

			context.beginPath();
			context.arc(centerX, centerY, radius, 0, Math.PI * 2);
			context.strokeStyle = "rgba(255, 255, 255, 0.2)";
			context.lineWidth = 2;
			context.stroke();
			context.beginPath();
			context.moveTo(centerX, centerY - radius + 28);
			context.lineTo(centerX - 16, centerY - radius - 14);
			context.lineTo(centerX + 16, centerY - radius - 14);
			context.closePath();
			context.fillStyle = accentColor;
			context.fill();
		};

		redraw();
		const observer = new ResizeObserver(redraw);
		observer.observe(canvas);
		return () => {
			disposed = true;
			observer.disconnect();
			for (const cached of subscriptions) cached.listeners.delete(redraw);
		};
	}, [
		colorScheme,
		props.items,
		props.rotation,
		props.width,
		props.height,
		hoverKey,
		selectedKey,
	]);

	return (
		<div
			className={props.className}
			style={{ position: "relative", width: "100%", height: "100%" }}
		>
			<canvas
				ref={canvasRef}
				width={props.width ?? 560}
				height={props.height ?? 560}
				style={{
					width: "100%",
					height: "100%",
					display: "block",
					cursor: hoverKey ? "pointer" : "default",
				}}
				role="img"
				tabIndex={props.items.length && !props.disabled ? 0 : -1}
				aria-label={`Wheel with ${props.items.length} items. Use arrow keys to browse and Enter to select.`}
				onPointerMove={(event) => {
					if (event.pointerType && event.pointerType !== "mouse") return;
					const item = hitTest(event.clientX, event.clientY);
					const key = item ? getWheelItemKey(item) : null;
					if (key !== hoverKey)
						setHover(key ? { items: props.items, key } : null);
				}}
				onPointerLeave={() => setHover(null)}
				onClick={(event) => {
					const item = hitTest(event.clientX, event.clientY);
					if (!item) return;
					setSelected({ items: props.items, key: getWheelItemKey(item) });
					props.onSelect?.(item);
				}}
				onKeyDown={(event) => {
					if (props.disabled || !props.items.length) return;
					const index = keyboard?.items === props.items ? keyboard.index : -1;
					if (
						["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(
							event.key,
						)
					) {
						event.preventDefault();
						const direction =
							event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
						const next =
							index < 0
								? direction > 0
									? 0
									: props.items.length - 1
								: (index + direction + props.items.length) % props.items.length;
						setKeyboard({ items: props.items, index: next });
						setHover({
							items: props.items,
							key: getWheelItemKey(props.items[next]),
						});
					} else if (
						(event.key === "Enter" || event.key === " ") &&
						index >= 0
					) {
						event.preventDefault();
						const item = props.items[index];
						setSelected({ items: props.items, key: getWheelItemKey(item) });
						props.onSelect?.(item);
					}
				}}
				onBlur={() => setHover(null)}
			>
				Wheel with {props.items.length} items
			</canvas>
			{props.onRoll && (
				<ActionIcon
					aria-label="Roll the wheel"
					variant="filled"
					color="blue"
					radius="50%"
					size={96}
					disabled={props.disabled}
					onClick={() => {
						setHover(null);
						setSelected(null);
						props.onRoll?.();
					}}
					style={{
						position: "absolute",
						left: "50%",
						top: "50%",
						transform: "translate(-50%, -50%)",
						border: "4px solid var(--mantine-color-gray-6)",
					}}
				>
					<IconPlayerPlayFilled size={42} />
				</ActionIcon>
			)}
		</div>
	);
}
