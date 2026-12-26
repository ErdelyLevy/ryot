import { Alert, Button, PasswordInput, Select, Stack, Text, TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { searchBrowserJackett, validJackettUrl } from "~/lib/player/jackett-browser";

export type TorrentSourceSettings = { type: "jacred" } | { type: "jackett"; url: string; apiKey: string };

const storageKey = (ownerId: string) => `ryot-player-torrent-source:${ownerId}`;
const jackettKey = (ownerId: string) => `${storageKey(ownerId)}:jackett`;

export function readTorrentSourceSettings(ownerId: string): TorrentSourceSettings {
	try {
		const value = JSON.parse(localStorage.getItem(storageKey(ownerId)) || "null");
		if (value?.type === "jackett" && typeof value.url === "string" && typeof value.apiKey === "string")
			return { type: "jackett", url: value.url, apiKey: value.apiKey };
	} catch { /* Missing or inaccessible local storage uses the default. */ }
	return { type: "jacred" };
}

export function TorrentSourceSettings(props: { ownerId: string; onChange?: () => void }) {
	const [type, setType] = useState<"jacred" | "jackett">("jacred");
	const [url, setUrl] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const [testing, setTesting] = useState(false);
	useEffect(() => {
		const settings = readTorrentSourceSettings(props.ownerId);
		setType(settings.type);
		let saved = settings.type === "jackett" ? settings : null;
		try { saved ||= JSON.parse(localStorage.getItem(jackettKey(props.ownerId)) || "null"); } catch { saved = null; }
		setUrl(typeof saved?.url === "string" ? saved.url : "");
		setApiKey(typeof saved?.apiKey === "string" ? saved.apiKey : "");
		setStatus(""); setError("");
	}, [props.ownerId]);
	function save() {
		setStatus(""); setError("");
		if (type === "jackett") {
			try {
				if (!validJackettUrl(url.trim()) || !apiKey.trim()) throw new Error();
			} catch { setError("Use HTTPS for a remote Jackett instance or HTTP with an IP address for a local instance. An API key is required."); return; }
		}
		try {
			const settings: TorrentSourceSettings = type === "jacred" ? { type } : { type, url: url.trim(), apiKey: apiKey.trim() };
			if (settings.type === "jackett") localStorage.setItem(jackettKey(props.ownerId), JSON.stringify(settings));
			localStorage.setItem(storageKey(props.ownerId), JSON.stringify(settings));
			setStatus("Settings saved in this browser.");
			props.onChange?.();
		} catch { setError("Could not save settings in this browser."); }
	}
	async function testConnection() {
		setStatus(""); setError("");
		if (!validJackettUrl(url.trim()) || !apiKey.trim()) { setError("Check your Jackett URL and API key."); return; }
		setTesting(true);
		try {
			await searchBrowserJackett({ url: url.trim(), apiKey: apiKey.trim() }, "test");
			setStatus("Jackett is reachable from this browser. You can now save your settings.");
		} catch (reason) { setError(reason instanceof Error ? reason.message : "Could not connect to Jackett."); }
		finally { setTesting(false); }
	}
	return <Stack gap="sm">
		<Select label="Search source" value={type} allowDeselect={false} data={[{ value: "jacred", label: "JacRed (ready to use)" }, { value: "jackett", label: "Your own Jackett" }]} onChange={(value) => { if (value === "jacred" || value === "jackett") { setType(value); setStatus(""); setError(""); } }} />
		<Text size="sm">Settings are specific to this browser and Ryot account. Set them up again on another device.</Text>
		<Text size="sm">Player uses results with magnet links. Private data and unapproved trackers are removed from these links, so some torrents may fail to play.</Text>
		{type === "jackett" ? <>
			<Text size="sm">Install and run <a href="https://github.com/Jackett/Jackett" target="_blank" rel="noreferrer">Jackett from its official repository</a>, add indexers, and copy the Torznab API URL and API key from its dashboard.</Text>
			<Text size="sm">Enable Allow CORS in Jackett and save your settings. Your browser may request local network access. Use HTTPS for a remote server to encrypt your API key in transit.</Text>
			<TextInput label="Torznab API URL" placeholder="http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab/api" value={url} onChange={(event) => setUrl(event.currentTarget.value)} />
			<PasswordInput label="Jackett API key" value={apiKey} onChange={(event) => setApiKey(event.currentTarget.value)} />
			<Button variant="default" onClick={testConnection} loading={testing}>Check connection</Button>
			<Text size="sm">The key is stored in this browser. Anyone with access to the browser profile can read it.</Text>
		</> : <Text size="sm">Search queries will be sent to the public JacRed service.</Text>}
		<Button onClick={save}>Save</Button>
		{status ? <Alert color="green" role="status">{status}</Alert> : null}
		{error ? <Alert color="red" role="alert">{error}</Alert> : null}
	</Stack>;
}
