// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// Jaunt configuration panel, opened from the Control Center.
// Lets the user set the Jaunt API URL and owner token, then test the
// connection and save/checkpoint/restore the running guest.

import { useState } from "react";
import { jauntInit, type JauntMachine } from "../jaunt-integration.ts";
import { useStore } from "../store.ts";

/** A settings row: label, input, and an optional right-side button. */
function Row({ label, input, right }: { label: string; input: React.ReactNode; right?: React.ReactNode }) {
	return (
		<div className="flex items-center gap-2 px-3 py-2 text-[12px]">
			<span className="w-[110px] text-faint">{label}</span>
			<div className="flex-1">{input}</div>
			{right && <div className="flex-none">{right}</div>}
		</div>
	);
}

/** A button styled like a settings row action. */
function ActionBtn({ label, onClick, disabled, className = "" }: { label: string; onClick: () => void; disabled?: boolean; className?: string }) {
	return (
		<button type="button" onClick={onClick} disabled={disabled}
			className={`text-left py-1.5 text-sm hover:bg-black/5 rounded ${className}`}>
			{label}
		</button>
	);
}

export function JauntSettings({ onClose }: { onClose: () => void }) {
	const [api, setApi] = useState("");
	const [token, setToken] = useState("");
	const [machine, setMachine] = useState<JauntMachine | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [link, setLink] = useState<string | null>(null);
	const [restoreLink, setRestoreLink] = useState<string>("");

	const init = async (useApi?: string, useToken?: string) => {
		if (machine) return;
		try {
			setStatus("Initializing…");
			const m = await jauntInit({
				owner: "default",
				token: useToken || token || undefined,
				apiUrl: useApi || api || undefined,
				cpus: 1,
				memMiB: 512,
			});
			setMachine(m);
			setStatus("Connected");
		} catch (e: any) {
			setError(e?.message || "Jaunt init failed");
			setStatus(null);
		}
	};

	const testConnection = async () => {
		setError(null);
		setStatus("Testing…");
		try {
			const m = await jauntInit({
				owner: "default",
				token: token || undefined,
				apiUrl: api || undefined,
				cpus: 1,
				memMiB: 512,
			});
			setMachine(m);
			setStatus("Connection OK");
		} catch (e: any) {
			setError(e?.message || "Connection failed");
			setStatus(null);
		}
	};

	const doSave = async () => {
		if (!machine) return;
		try {
			setStatus("Saving checkpoint…");
			const result = await machine.save({ label: `checkpoint-${Date.now()}` });
			setLink(result.link);
			setStatus("Checkpoint saved");
		} catch (e: any) {
			setError(e?.message || "Save failed");
			setStatus(null);
		}
	};

	const doRestore = async () => {
		if (!machine) return;
		try {
			setStatus("Restoring…");
			await machine.restore(restoreLink);
			setStatus("Restored");
		} catch (e: any) {
			setError(e?.message || "Restore failed");
			setStatus(null);
		}
	};

	return (
		<div className="flex flex-col gap-1">
			<div className="px-3 pt-2 pb-1">
				<h2 className="text-sm font-semibold">Jaunt checkpoint/restore</h2>
				<p className="text-xs text-faint mt-0.5">
					Save and restore the running guest across browser tabs and devices.
				</p>
			</div>
			<Row label="API URL">
				<input type="text" value={api} onChange={(e) => setApi(e.target.value)}
					placeholder="https://unkernel.sslip.mywire.org:8787" className="w-full text-xs border rounded px-1 py-1" />
			</Row>
			<Row label="Owner token">
				<input type="text" value={token} onChange={(e) => setToken(e.target.value)}
					placeholder="Set VITE_JAUNT_TOKEN in deployment" className="w-full text-xs border rounded px-1 py-1" />
			</Row>
			<Row label="Connection">
				<ActionBtn label="Test connection" onClick={testConnection} disabled={!token} />
			</Row>
			{status && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-ok)" }}>{status}</div>}
			{error && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-err)" }}>{error}</div>}
			<div className="px-3 pt-2">
				<h3 className="text-xs font-semibold mb-1">Guest checkpoint</h3>
				<ActionBtn label="Save checkpoint" onClick={doSave} disabled={!machine} />
				{link && (
					<div className="mt-1 px-1">
						<label className="text-xs block mb-1">Checkpoint link:</label>
						<input type="text" value={link} readOnly className="w-full text-xs border rounded px-1 py-1" onClick={(e) => e.target.select()} />
						<button onClick={() => navigator.clipboard.writeText(link || "")} className="text-xs ml-1">Copy</button>
					</div>
				)}
			</div>
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Restore</h3>
				<input type="text" value={restoreLink} onChange={(e) => setRestoreLink(e.target.value)}
					placeholder="https://…/m/m_…" className="w-full text-xs border rounded px-1 py-1" />
				<ActionBtn label="Restore from link" onClick={doRestore} disabled={!machine} />
			</div>
			<div className="px-3 pt-2 pb-2">
				<ActionBtn label="Close" onClick={onClose} className="w-full" />
			</div>
		</div>
	);
}