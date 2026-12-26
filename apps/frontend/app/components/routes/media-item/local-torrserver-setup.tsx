import {
	Alert,
	Anchor,
	Button,
	Collapse,
	NumberInput,
	PasswordInput,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import { useEffect, useRef, useState } from "react";

export type LocalTorrServerConnection = { port: number; username: string; password: string };

export function LocalTorrServerSetup(props: { onConnect?: (connection: LocalTorrServerConnection | null) => void }) {
	const [opened, setOpened] = useState(false);
	const [port, setPort] = useState<string | number>(8090);
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [loading, setLoading] = useState(false);
	const requestId = useRef(0);
	const abort = useRef<AbortController | null>(null);
	useEffect(() => () => { requestId.current++; abort.current?.abort(); }, []);
	function disconnect() {
		requestId.current++; abort.current?.abort(); abort.current = null;
		props.onConnect?.(null); setStatus(null); setLoading(false);
	}
	const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(
		null,
	);

	function downloadConfig() {
		if (!username || username.includes(":") || !password) {
			setStatus({ ok: false, message: "Choose a TorrServer username and password first." });
			return;
		}
		const file = new Blob([JSON.stringify({ [username]: password }, null, 2)], {
			type: "application/json",
		});
		const url = URL.createObjectURL(file);
		const link = document.createElement("a");
		link.href = url;
		link.download = "accs.db";
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
		setStatus(null);
	}

	async function check() {
		disconnect();
		const current = requestId.current;
		const controller = new AbortController(); abort.current = controller;
		const numericPort = Number(port);
		if (
			!Number.isInteger(numericPort) ||
			numericPort < 1 ||
			numericPort > 65535 ||
			!username ||
			username.includes(":") ||
			!password
		) {
			setStatus({
				ok: false,
				message: "Enter a port between 1 and 65535, a username without a colon, and a password.",
			});
			return;
		}
		setLoading(true);
		setStatus(null);
		try {
			const url = `http://127.0.0.1:${numericPort}/torrents`;
			const unauthenticated = await fetch(url, {
				method: "POST",
				credentials: "omit",
				cache: "no-store",
				redirect: "error",
				signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "list" }),
			});
			await unauthenticated.body?.cancel();
			if (requestId.current !== current) return;
			if (unauthenticated.status !== 401) {
				setStatus({
					ok: false,
					message:
						"Could not verify that TorrServer requires a password. Enable --httpauth and try again.",
				});
				return;
			}
			const bytes = new TextEncoder().encode(`${username}:${password}`);
			const authorization = `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`;
			const response = await fetch(url, {
				method: "POST",
				credentials: "omit",
				cache: "no-store",
				redirect: "error",
				signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
				headers: {
					"Content-Type": "application/json",
					Authorization: authorization,
				},
				body: JSON.stringify({ action: "list" }),
			});
			await response.body?.cancel();
			if (requestId.current !== current) return;
			if (response.ok) props.onConnect?.({ port: numericPort, username, password });
			setStatus(
				response.ok
					? {
							ok: true,
							message:
								"TorrServer connected. Connection details are kept in memory while this window is open.",
						}
					: {
							ok: false,
							message:
								response.status === 401
									? "TorrServer rejected the username or password."
									: "TorrServer returned an error. Check its settings.",
						},
			);
		} catch {
			if (requestId.current !== current) return;
			setStatus({
				ok: false,
				message:
					"Could not verify the connection. Make sure TorrServer is running, the port is correct, and your browser can access local applications. Browser or server settings may also block the request.",
			});
		} finally {
			if (requestId.current === current) { setPassword(""); setLoading(false); abort.current = null; }
		}
	}

	return (
		<Stack gap="xs">
			<Button
				variant="subtle"
				onClick={() => setOpened((value) => !value)}
				aria-expanded={opened}
			>
				Set up TorrServer on this computer
			</Button>
			<Collapse in={opened}>
				<Stack gap="xs">
					<Text size="sm">
						1. Download the Windows version of TorrServer into a separate folder from the{" "}
						<Anchor
							href="https://github.com/YouROK/TorrServer/releases/latest"
							target="_blank"
							rel="noopener noreferrer"
						>
							official release
						</Anchor>
						. Choose TorrServer-windows-amd64.exe.
					</Text>
					<Text size="sm">
						2. Choose a username and a strong password, enter them below, then select “Download
						accs.db”. Move the downloaded file into the TorrServer folder. It contains
						your password, so do not share it. For details, see the{" "}
						<Anchor
							href="https://github.com/YouROK/TorrServer/blob/master/README.md#authentication"
							target="_blank"
							rel="noopener noreferrer"
						>
							official documentation
						</Anchor>
						.
					</Text>
					<Text size="sm">
						3. Open Windows Terminal in this folder and run:
					</Text>
					<Text component="code" size="sm">
						.\TorrServer-windows-amd64.exe --httpauth --ip 127.0.0.1 --path .
					</Text>
					<Text size="sm">
						4. Enter the connection details below and select “Check connection”. If your browser
						asks for permission to access local applications, allow it.
						Your password stays in your browser. The password field is cleared after verification, and the connection details stay in memory until you disconnect or close the window.
					</Text>
					<Alert color="orange">
						Anyone with the stream URL and access to the local TorrServer service can
						open an already added video without a password. Run
						TorrServer on 127.0.0.1 as shown above and grant local network access
						only to trusted websites.
					</Alert>
					<NumberInput
						label="Local port"
						value={port}
						onChange={(value) => { disconnect(); setPort(value); }}
						min={1}
						max={65535}
						allowDecimal={false}
					/>
					<TextInput
						label="TorrServer username"
						value={username}
						onChange={(event) => { disconnect(); setUsername(event.currentTarget.value); }}
						autoComplete="off"
					/>
					<PasswordInput
						label="TorrServer password"
						value={password}
						onChange={(event) => { disconnect(); setPassword(event.currentTarget.value); }}
						autoComplete="new-password"
					/>
					<Button variant="light" onClick={downloadConfig}>
						Download accs.db
					</Button>
					<Button variant="default" onClick={check} loading={loading}>
						Check connection
					</Button>
					<Button variant="subtle" onClick={() => { disconnect(); setPassword(""); }}>Disconnect TorrServer</Button>
					{status ? (
						<Alert color={status.ok ? "green" : "orange"} role="status">
							{status.message}
						</Alert>
					) : null}
				</Stack>
			</Collapse>
		</Stack>
	);
}
