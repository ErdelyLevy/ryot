import { Button, NumberInput, Stack, Switch } from "@mantine/core";
import type { WheelSettings } from "./api";

type WheelSpinSettingsProps = {
	busy: boolean;
	loading: boolean;
	settings: WheelSettings;
	onChange: (settings: WheelSettings) => void;
	onSave: () => void;
};

export function WheelSpinSettings(props: WheelSpinSettingsProps) {
	return (
		<Stack>
			<NumberInput
				label="Spin duration (seconds)"
				min={10}
				max={30}
				step={1}
				value={props.settings.spin_duration}
				onChange={(value) =>
					props.onChange({
						...props.settings,
						spin_duration: Number(value) || 20,
					})
				}
			/>
			<NumberInput
				label="Spin speed"
				min={0.2}
				max={2}
				step={0.1}
				decimalScale={1}
				value={props.settings.spin_speed}
				onChange={(value) =>
					props.onChange({
						...props.settings,
						spin_speed: Number(value) || 1,
					})
				}
			/>
			<Switch
				label="Mute sound"
				checked={props.settings.sound_muted}
				onChange={(event) =>
					props.onChange({
						...props.settings,
						sound_muted: event.currentTarget.checked,
					})
				}
			/>
			<Button
				loading={props.busy}
				disabled={props.loading}
				onClick={props.onSave}
			>
				Save settings
			</Button>
		</Stack>
	);
}
