// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// The top bar's popovers, macOS menu-bar extras: plain panels (style.css
// .popover) under the bar's right side, all on BarPopover.
// - The Control Center (#tb-cc), opened by the bar's last item (TopBar.tsx
//   #tb-status, two switches). Top to bottom:
//   - the machine's state, quietly: a dot in its colour (running green;
//     starting, suspending or held amber; suspended grey; halted dim; error
//     red), the state's name (store label) and the guest's uptime;
//   - quick settings, as small round icon buttons (the word is the tooltip;
//     pressed ones stronger), only what changes at once: Full screen (the
//     page; where the browser has it, or iPhone's hint), Wallpaper (Random:
//     the next photo, the popover stays; any other wallpaper: Settings,
//     Desktop), Display (while a program has the display open: shows the
//     Display window, or minimizes it). Boot options (network, guest GL,
//     sound, memory…) apply on reboot, so they stay in Settings;
//   - Settings…, System…, the kernel log, the keyboard shortcuts and About
//     unkernel (with their keys, as in the menus; #tb-cc-settings,
//     #tb-cc-system, #tb-cc-log, #tb-cc-keys, #tb-cc-about);
//   - power: Suspend (Resume once suspended), Reboot ("Reboot to apply"
//     while Settings' options differ from this boot's; asks first,
//     ui.confirmReboot()), and while in safe mode with a distro, Leave safe
//     mode (asks first). The items keep the old power menu's ids
//     (#tb-suspend, #tb-resume, #tb-reboot).
// - The applets' panels (#tb-<id>-panel: applets/Applet.tsx AppletPanel,
//   one module per applet), opened by their items in the bar.
// Behaviour, all (the opener, TopBar.tsx, keeps which is open and how it
// opened): a press anywhere but on it or the bar's controls that open them
// closes it; Esc closes it wherever the focus is (a mouse open leaves the
// focus in the terminal: presses on its buttons never take it); Tab,
// Shift-Tab and the arrow keys move through its buttons (wrapping), Home and
// End. Opened from the keyboard its first button takes the focus. Picking an
// item or Display closes it; the other tiles keep it. Each carries
// data-tb-pop, which the bar (TopBar.tsx) and focus.ts (BARS) look for.
// Portaled to <body> at the menus' layer (--z-menu, over the toast); under
// sm (phones) a sheet across the page under the bar, else its width (CC_W,
// an applet's own), its right edge under its anchor's, kept EDGE px inside
// the viewport; taller than the room below the bar, it scrolls. An anchor in
// the page's lower half (a desktop theme's bottom panel) has it above.
import { useEffect, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { nextRandom, setWallpaper, useDesktop } from "../desktop.ts";
import { DISPLAY_WIN, offerFullscreen, toggleDisplay, toggleFullscreen, useFullscreen } from "../display.ts";
import { fmtUptime } from "../format.ts";
import { useOutsidePress } from "../hooks.ts";
import { PREFIX_SHORT } from "../keys.ts";
import { KW } from "../kw.ts";
import { useStats } from "../stats.ts";
import { isRunning, phase, useStore, type Phase } from "../store.ts";
import { openSection, openSettings, SETTINGS, SYSTEM } from "../sysapps.ts";
import { openItem } from "../winmenu.tsx";
import { isVisible, useWm } from "../wm.ts";
import { openAbout } from "./About.tsx";
import { jauntInit, jauntReconnect, type JauntMachine } from "../jaunt-integration.ts";
import { DisplayIcon, FullscreenIcon, LayersIcon, LogIcon, PauseIcon, PlayIcon, RebootIcon, ShuffleIcon, Triangle } from "./icons.tsx";
import { menuKeys } from "./KeyHint.tsx";
import type { MenuEntry, MenuItem } from "./Menu.tsx";

/** How it closed: Esc, a press elsewhere, an item picked. */
export type CcClose = "key" | "away" | "pick";

const EDGE = 8, GAP = 6, CC_W = 300;

/** The state dot's colour by phase. */
const DOT: Record<Phase, string> = {
	running: "var(--color-ok)", starting: "var(--color-warn)", suspending: "var(--color-warn)", held: "var(--color-warn)",
	suspended: "var(--color-muted)", halted: "var(--color-off)", error: "var(--color-err)",
};

/** A quick setting: a small round icon button (its word is the tooltip and the label); `on` draws it pressed. */
function Tile({ id, label, title, icon, on, busy, onClick }: {
	id: string; label: string; title: string; icon: ReactNode; on?: boolean; busy?: boolean; onClick: () => void;
}) {
	return (
		<button id={id} type="button" title={title} aria-label={label} aria-pressed={on} aria-busy={busy || undefined} onClick={() => { if (!busy) onClick(); }}
			className={`flex size-8 flex-none items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink/50 pointer-coarse:size-(--hit) ${
				on ? "bg-ink/[0.22] text-fg" : "bg-ink/[0.08] text-muted hover:bg-ink/[0.14] hover:text-fg"} ${busy ? "opacity-60" : ""}`}>
			<span aria-hidden="true" className="flex">{icon}</span>
		</button>
	);
}

/** A row as in the menus (Menu.tsx): icon, label, its key on the right. */
function Item({ it, onPick }: { it: MenuItem; onPick: (it: MenuItem) => void }) {
	return (
		<button id={it.id} type="button" disabled={it.disabled} onClick={() => onPick(it)}
			className="mx-1 flex items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[12.5px] text-muted enabled:hover:bg-ink/10 enabled:hover:text-fg focus-visible:bg-ink/10 focus-visible:text-fg focus-visible:outline-none disabled:opacity-40 pointer-coarse:py-3">
			<span aria-hidden="true" className="inline-flex w-[13px] flex-none justify-center">{it.icon}</span>
			<span className="truncate">{it.label}</span>
			{it.keys && <span className="ml-auto pl-4 text-[11px] text-faint">{it.keys}</span>}
		</button>
	);
}

export const Sep = () => <div role="separator" className="my-1 border-t border-ink/10" />;

/** What the opener passes to a popover. */
export interface PopoverProps {
	/** The bar's control under which it opens (its rect is read on each render: it moves with the bar). */
	anchorId: string;
	/** Opened from the keyboard: its first button takes the focus. */
	kb: boolean;
	/** Presses on these do not close it (the bar's controls that open it: their click toggles it). */
	inside: (t: EventTarget | null) => boolean;
	onClose: (how: CcClose) => void;
}

/**
 * The popover itself: placement, closing, the keys; `children` gets pick(), which closes it and runs the item.
 * Opened from the keyboard, its `[data-autofocus]` button (else its first) takes the focus. Also the applets' panels (applets/Applet.tsx).
 */
export function BarPopover({ id, label, width, anchorId, kb, inside, onClose, children }: PopoverProps & {
	id: string; label: string; width: number; children: (pick: (it: MenuItem) => void) => ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	const close = useRef(onClose);
	close.current = onClose;
	const [, relayout] = useReducer((n: number) => n + 1, 0);
	useOutsidePress((t) => !!box.current?.contains(t as Node) || inside(t), () => close.current("away"));
	const buttons = () => [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
	// Opened (or kept, after a hover opened it) from the keyboard: its first button takes the focus.
	useEffect(() => { if (kb) (box.current?.querySelector<HTMLButtonElement>("button[data-autofocus]:not(:disabled)") ?? buttons()[0])?.focus({ preventScroll: true }); }, [kb]);
	useEffect(() => {
		// Esc closes it wherever the focus is (opened with the mouse, the terminal keeps it); the guest does not get that Esc.
		const key = (e: globalThis.KeyboardEvent) => {
			if (e.key !== "Escape" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			close.current("key");
		};
		addEventListener("keydown", key, true);
		addEventListener("resize", relayout);
		return () => {
			removeEventListener("keydown", key, true);
			removeEventListener("resize", relayout);
		};
	}, []);
	const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
		e.stopPropagation();
		const list = buttons(), i = list.indexOf(document.activeElement as HTMLButtonElement);
		const go = (n: number) => list[(n + list.length) % list.length]?.focus({ preventScroll: false });
		switch (e.key) {
			case "ArrowDown": case "ArrowRight": go(i + 1); break;
			case "ArrowUp": case "ArrowLeft": go(i < 0 ? -1 : i - 1); break;
			case "Tab": go(e.shiftKey ? (i < 0 ? -1 : i - 1) : i + 1); break;
			case "Home": go(0); break;
			case "End": go(-1); break;
			default: return;
		}
		e.preventDefault();
	};
	const pick = (it: MenuItem) => { close.current("pick"); it.run(); };

	const a = document.getElementById(anchorId)?.getBoundingClientRect();
	const bar = document.getElementById("topbar")?.getBoundingClientRect();
	const top = (a && a.height > 0 ? a.bottom : bar?.bottom ?? 32) + GAP;
	const sheet = innerWidth < 640;
	const right = a && a.width > 0 ? a.right : innerWidth - EDGE;
	const left = Math.max(EDGE, Math.min(right - width, innerWidth - EDGE - width));
	// An anchor in the page's lower half (a desktop theme's bottom panel, themes/): it opens above it instead, its bottom GAP px over the anchor's top.
	const up = !!a && a.height > 0 && a.top > innerHeight / 2;
	const room = up ? Math.round(a.top - GAP) : 0;
	const place = up ? (sheet ? { left: EDGE, right: EDGE, bottom: innerHeight - room } : { left, bottom: innerHeight - room, width })
		: sheet ? { left: EDGE, right: EDGE, top } : { left, top, width };

	return createPortal(
		<div ref={box} id={id} role="dialog" aria-label={label} data-tb-pop="" onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}
			// A press on a button keeps the focus where it is (the terminal), as the bar's own buttons do.
			onMouseDown={(e) => { if ((e.target as Element).closest("button")) e.preventDefault(); }}
			className="popover fixed z-(--z-menu) flex flex-col overflow-y-auto overscroll-contain rounded-xl py-1.5 font-mono select-none"
			style={{ ...place, maxHeight: up ? `${room - EDGE}px` : `calc(100dvh - ${Math.round(top) + EDGE}px)` }}>
			{children(pick)}
		</div>,
		document.body,
	);
}

/** Jaunt settings row: label + input + optional right button. */
function JauntRow({ label, children, right }: { label: string; children?: React.ReactNode; right?: React.ReactNode }) {
	return (
		<div className="flex items-center gap-2 px-3 py-2 text-[12px]">
			<span className="w-[110px] text-faint">{label}</span>
			<div className="flex-1">{children}</div>
			{right && <div className="flex-none">{right}</div>}
		</div>
	);
}

/** Jaunt settings action button. */
function JauntActionBtn({ label, onClick, disabled, className = "", title }: { label: string; onClick: () => void; disabled?: boolean; className?: string; title?: string }) {
	return (
		<button type="button" onClick={onClick} disabled={disabled} title={title}
			className={`w-full text-left py-2 text-sm border border-ink rounded hover:bg-ink/5 disabled:opacity-50 disabled:hover:bg-transparent ${className}`}>
			{label}
		</button>
	);
}

/** Jaunt checkpoint/restore settings panel, rendered inside Control Center popover. */
function JauntSettings({ onClose }: { onClose: () => void }) {
	const STORAGE_KEY = "unkernel-jaunt-machine-link";
	const [api, setApi] = useState(typeof __VITE_JAUNT_API__ !== "undefined" ? __VITE_JAUNT_API__ : "");
	const [token, setToken] = useState(typeof __VITE_JAUNT_TOKEN__ !== "undefined" ? __VITE_JAUNT_TOKEN__ : "");
	const [machine, setMachine] = useState<JauntMachine | null>(null);
	const machineRef = useRef<JauntMachine | null>(null);
	useEffect(() => { machineRef.current = machine; }, [machine]);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [link, setLink] = useState<string | null>(null);
	const [linkType, setLinkType] = useState<"save" | "share" | null>(null);
	const [restoreLink, setRestoreLink] = useState<string>("");
	const [checkpoints, setCheckpoints] = useState<{ label: string; seq: number; link: string; type: string }[]>([]);
	const [shareExpiresInMs, setShareExpiresInMs] = useState<string>("");
	const [checkpointName, setCheckpointName] = useState<string>("");

	const [configStatus, setConfigStatus] = useState<string | null>(null);
	const [configLoading, setConfigLoading] = useState(false);

	const loadConfig = async () => {
		setConfigLoading(true);
		try {
			// Try build-time define first, then runtime endpoint, then import.meta.env.
			const buildApi = typeof __VITE_JAUNT_API__ !== "undefined" ? __VITE_JAUNT_API__ : "";
			const buildToken = typeof __VITE_JAUNT_TOKEN__ !== "undefined" ? __VITE_JAUNT_TOKEN__ : "";
			const metaApi = typeof import.meta.env !== "undefined" && import.meta.env.VITE_JAUNT_API ? String(import.meta.env.VITE_JAUNT_API) : "";
			const metaToken = typeof import.meta.env !== "undefined" && import.meta.env.VITE_JAUNT_TOKEN ? String(import.meta.env.VITE_JAUNT_TOKEN) : "";

			if (!api && buildApi) { setApi(buildApi); setConfigStatus("build"); }
			if (!token && buildToken) { setToken(buildToken); }
			if (!api && metaApi) { setApi(metaApi); setConfigStatus("meta"); }
			if (!token && metaToken) { setToken(metaToken); }

			// Fall back to the server runtime endpoint.
			const res = await fetch("/api/jaunt-config", { cache: "no-store" });
			if (res.ok) {
				const { apiUrl, token: cfgToken } = await res.json();
				if (!api && apiUrl) { setApi(apiUrl); setConfigStatus("runtime"); }
				if (!token && cfgToken) { setToken(cfgToken); }
			} else {
				setConfigStatus(`http ${res.status}`);
			}
		} catch (e: any) {
			setConfigStatus(`fetch error: ${e?.message || String(e)}`);
		} finally {
			setConfigLoading(false);
		}
	};

	useEffect(() => {
		void loadConfig();
		// On mount, try to reconnect to an existing machine from localStorage
		// so checkpoints survive closing and reopening the dialog.
		async function tryReconnect() {
			try {
				const stored = localStorage.getItem(STORAGE_KEY);
				if (stored && token && !machine && !error) {
					setStatus("Reconnecting…");
					const m = await jauntReconnect({
						link: stored,
						token,
						apiUrl: api || undefined,
					});
					// Verify the machine still exists on the server by calling checkpoints directly.
					// doListCheckpoints() swallows errors internally, so we call m.checkpoints()
					// directly here so it throws if the machine is gone.
					// If the machine was cleaned up (lease expired, server restarted),
					// fall through to init() to create a new one.
					try {
						await m.checkpoints();
						setMachine(m);
						machineRef.current = m;
						setStatus("Connected");
						void doListCheckpoints();
						return true;
					} catch (e: any) {
						setMachine(null);
						machineRef.current = null;
						return false;
					}
				}
			} catch (e: any) {
				// Reconnection failed — fall through to init() below
				console.debug("Jaunt reconnect failed:", e?.message);
			}
			return false;
		}
		void (async () => {
			const reconnected = await tryReconnect();
			if (!reconnected && token && !machine) {
				setError(null);
				void init();
			}
		})();
	}, []);

	// Re-fetch checkpoints whenever the machine (re)connects, so the list
	// survives closing and reopening the dialog.
	useEffect(() => {
		if (!machine) return;
		void doListCheckpoints();
	}, [machine]);

	const init = async (useApi?: string, useToken?: string) => {
		if (machineRef.current) return;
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
			machineRef.current = m;
			localStorage.setItem(STORAGE_KEY, m.machine.link);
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
			machineRef.current = m;
			localStorage.setItem(STORAGE_KEY, m.machine.link);
			setStatus("Connection OK");
		} catch (e: any) {
			setError(e?.message || "Connection failed");
			setStatus(null);
		}
	};

	const doSave = async () => {
		if (!machine) return;
		// If the machine was reconnected without a kernel (no full init),
		// create a new machine with a kernel so we can save a checkpoint.
		if (!machine.kernel) {
			setStatus("Creating new machine…");
			setMachine(null);
			machineRef.current = null;
			await init();
			const newMachine = machineRef.current;
			if (!newMachine || !newMachine.kernel) {
				setError("Failed to create machine for checkpoint");
				setStatus(null);
				return;
			}
			try {
				setStatus("Saving checkpoint…");
				const result = await newMachine.save({ label: checkpointName || `checkpoint-${Date.now()}` });
				setLink(result.link);
				setLinkType("save");
				setStatus("Checkpoint saved (lease-tied)");
				await doListCheckpoints();
			} catch (e: any) {
				setError(e?.message || "Save failed");
				setStatus(null);
			}
			return;
		}
		try {
			setStatus("Saving checkpoint…");
			// machine.save() ties the link to the active writer lease — the link
			// only works while the source machine stays running.
			const result = await machine.save({ label: checkpointName || `checkpoint-${Date.now()}` });
			setLink(result.link);
			setLinkType("save");
			setStatus("Checkpoint saved (lease-tied)");
			await doListCheckpoints();
		} catch (e: any) {
			setError(e?.message || "Save failed");
			setStatus(null);
		}
	};

	const doShare = async () => {
		if (!machine) return;
		try {
			setStatus("Creating share link…");
			// machine.share() shares an EXISTING checkpoint by label/seq.
			// With no selection, it shares the latest checkpoint.
			const expiresInMs = shareExpiresInMs ? parseInt(shareExpiresInMs, 10) : undefined;
			const result = await machine.share({ expiresInMs });
			setLink(result.link);
			setLinkType("share");
			setStatus("Share link created (independent)");
		} catch (e: any) {
			setError(e?.message || "Share failed");
			setStatus(null);
		}
	};

	const doStop = async () => {
		if (!machine) return;
		try {
			setStatus("Stopping machine…");
			await machine.stop();
			setStatus("Machine stopped — lease released");
		} catch (e: any) {
			setError(e?.message || "Stop failed");
			setStatus(null);
		}
	};

	const doListCheckpoints = async () => {
		if (!machine) return;
		try {
			setStatus("Listing checkpoints…");
			const list = await machine.checkpoints();
			setCheckpoints((list || []).map((cp: any) => ({
				label: cp.label || "unknown",
				seq: cp.seq ?? 0,
				link: cp.link || "",
				type: cp.type || "save",
			})));
			setStatus(`Found ${list.length} checkpoint(s)`);
		} catch (e: any) {
			setError(e?.message || "List failed");
			setStatus(null);
		}
	};

	const doRollback = async (label: string) => {
		if (!machine) return;
		// Rollback requires a kernel to restore to — a reconnected machine
		// (no full init) has no kernel, so create a new machine first.
		if (!machine.kernel) {
			setStatus("Creating new machine…");
			setMachine(null);
			machineRef.current = null;
			await init();
			const newMachine = machineRef.current;
			if (!newMachine || !newMachine.kernel) {
				setError("Failed to create machine for rollback");
				setStatus(null);
				return;
			}
			try {
				setStatus("Rolling back…");
				await newMachine.rollback({ label });
				setStatus("Rolled back");
				void doListCheckpoints();
			} catch (e: any) {
				if (e?.message?.includes("active lease")) {
					setError("Rollback blocked: active lease. Click 'Stop machine' to release the lease, then try again.");
				} else {
					setError(e?.message || "Rollback failed");
				}
				setStatus(null);
			}
			return;
		}
		try {
			setStatus("Rolling back…");
			await machine.rollback({ label });
			setStatus("Rolled back");
			void doListCheckpoints();
		} catch (e: any) {
			if (e?.message?.includes("active lease")) {
				setError("Rollback blocked: active lease. Click 'Stop machine' to release the lease, then try again.");
			} else if (e?.message?.includes("get")) {
				setError("Rollback failed: the machine may need to be restarted. Close and reopen the Jaunt dialog to create a fresh machine, then try again.");
			} else {
				setError(e?.message || "Rollback failed");
			}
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
			<JauntRow label="API URL">
				<input id="jaunt-api-url" type="text" value={api} onChange={(e) => setApi(e.target.value)}
					placeholder="https://unkernel.sslip.mywire.org:8787"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</JauntRow>
			<JauntRow label="Owner token">
				<input id="jaunt-owner-token" type="password" value={token} onChange={(e) => setToken(e.target.value)}
					placeholder="••••••••"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</JauntRow>
			<JauntRow label="Checkpoint name">
				<input id="jaunt-checkpoint-name" type="text" value={checkpointName} onChange={(e) => setCheckpointName(e.target.value)}
					placeholder="checkpoint-1234567890"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</JauntRow>
			<div className="px-3 py-2 flex items-center gap-2">
				<button type="button" onClick={testConnection} disabled={!token}
					className="text-left py-1.5 text-sm hover:bg-black/5 rounded flex-1">
					Test connection
				</button>
				<button type="button" onClick={loadConfig} disabled={configLoading}
					className="text-left py-1.5 text-xs hover:bg-black/5 rounded px-2">
					Load config
				</button>
			</div>
			{status && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-ok)" }}>{status}</div>}
			{error && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-err)" }}>{error}</div>}
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Guest Checkpoints / Share Links</h3>
				<JauntActionBtn label="Save checkpoint" onClick={doSave} disabled={!machine} title="Create a lease-tied checkpoint (link only works while this machine is running). If reconnected without a kernel, clicking this creates a new machine first." />
				<JauntActionBtn label="List checkpoints" onClick={doListCheckpoints} disabled={!machine} title="Show all saved checkpoints with links and types" />
				<JauntActionBtn label="Create share link" onClick={doShare} disabled={!machine || checkpoints.length === 0} title="Create an independent share link for the latest checkpoint (works after this tab closes). Save a checkpoint first." />
				<JauntActionBtn label="Stop machine" onClick={doStop} disabled={!machine} title="Release the writer lease and stop the guest" />
				{link && (
					<div className="mt-1 px-1">
						<label className="text-xs block mb-1">Checkpoint link ({linkType === "share" ? "independent" : "lease-tied"}):</label>
						<div className="flex items-center gap-1">
							<input type="text" value={link} readOnly className="flex-1 text-xs border rounded px-1 py-1" onClick={(e) => e.target.select()} />
							<button onClick={() => navigator.clipboard.writeText(link || "")} className="text-xs ml-1">Copy</button>
						</div>
					</div>
				)}
				{shareExpiresInMs && (
					<div className="mt-1 px-1">
						<label className="text-xs block mb-1">Share expires in (ms):</label>
						<input type="number" value={shareExpiresInMs} onChange={(e) => setShareExpiresInMs(e.target.value)}
							placeholder="604800000" className="w-full text-xs border rounded px-1 py-1" />
					</div>
				)}
				{!shareExpiresInMs && linkType === "share" && (
					<div className="px-1 py-0.5 text-[10px] text-faint">Share links expire after 7 days by default.</div>
				)}
			</div>
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Restore</h3>
				<input type="text" value={restoreLink} onChange={(e) => setRestoreLink(e.target.value)}
					placeholder="https://…/m/m_…" className="w-full text-xs border rounded px-1 py-1" />
				<JauntActionBtn label="Restore from link" onClick={doRestore} disabled={!machine} />
			</div>
			{checkpoints.length > 0 && (
				<div className="px-3 pt-2 border-t border-ink/10">
					<h3 className="text-xs font-semibold mb-1">Saved checkpoints</h3>
					<ul className="space-y-1">
						{checkpoints.map((cp) => (
							<li key={cp.seq} className="flex items-center gap-2 px-1 py-1 text-xs border rounded bg-white/90"
								title={cp.label}>
								<span className="w-[60px] truncate">{cp.label}</span>
								<span className="w-[16px] text-[10px] text-faint">#{cp.seq}</span>
								<span className="w-[32px] text-[10px] text-faint">{cp.type}</span>
								<input type="text" value={cp.link} readOnly className="flex-1 text-xs border-none bg-transparent" onClick={(e) => e.target.select()} />
								<button onClick={() => doRollback(cp.label)} className="text-[10px] hover:text-err">Rollback</button>
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="px-3 pt-2 pb-2">
				<JauntActionBtn label="Close" onClick={onClose} className="w-full" />
			</div>
		</div>
	);
}

/** The Control Center (#tb-cc): the state, quick settings, About and the system apps, power. */
export function ControlCenter(props: PopoverProps) {
	const ui = KW.ui!;
	const cfg = KW.config;
	const st = useStats("lite");
	const label = useStore((s) => s.label);
	const ph = useStore(phase);
	const running = useStore(isRunning);
	const suspended = useStore((s) => s.suspended);
	useStore((s) => s.options); // "Reboot to apply" follows the options
	const displayOn = useStore((s) => s.display.attached);
	const displayShown = useWm((s) => { const w = s.windows.find((x) => x.id === DISPLAY_WIN); return !!w && isVisible(w, s); });
	const fs = useFullscreen();
	const random = useDesktop((s) => s.prefs.wallpaper.kind === "random");
	const rolling = useDesktop((s) => s.pending === "random");
	const [jauntOpen, setJauntOpen] = useState(false);
	const [ccOpen, setCcOpen] = useState(true);

	const up = ph === "running" || ph === "held" || ph === "suspending" ? st.guest?.raw.uptime ?? null : null;
	const tiles = (pick: (it: MenuItem) => void): ReactNode[] => {
		const out: ReactNode[] = [];
		if (offerFullscreen())
			out.push(<Tile key="fs" id="tb-cc-fullscreen" label="Full screen" title={fs ? "Leave full screen" : "Full screen: the page without the browser's bars"} on={fs}
				icon={<FullscreenIcon on={fs} size={16} />} onClick={() => void toggleFullscreen().then((msg) => { if (msg) ui.toast(msg); })} />);
		// Always the shuffle: another random photo, which also turns Random on when a wallpaper was pinned (Settings, Desktop pins one again).
		out.push(<Tile key="wp" id="tb-cc-wallpaper" label="Random wallpaper" title="Random wallpaper: another photo" busy={rolling} icon={<ShuffleIcon size={16} />}
			onClick={() => void (random ? nextRandom() : setWallpaper({ kind: "random" }))} />);
		if (displayOn)
			out.push(<Tile key="dpy" id="tb-cc-display" label="Display" title={displayShown ? "Minimize the Display window" : "Show the Display window"} on={displayShown}
				icon={<DisplayIcon size={16} />} onClick={() => pick({ label: "Display", run: toggleDisplay })} />);
		return out;
	};

	const apps: MenuItem[] = [
		{ ...openItem(SETTINGS, openSettings)!, id: "tb-cc-settings" },
		{ ...openItem(SYSTEM, () => openSection("status"))!, id: "tb-cc-system" },
		{ id: "tb-cc-jaunt", label: "Jaunt checkpoint", icon: <span className="font-mono text-[10px]">🔖</span>, run: () => setJauntOpen(true) },
		{ id: "tb-cc-log", label: "Kernel log", icon: <LogIcon />, keys: menuKeys("log"), run: () => openSection("log") },
		{ id: "tb-cc-keys", label: "Keyboard shortcuts", icon: <span className="font-mono text-[10px]">{PREFIX_SHORT}</span>, keys: menuKeys("keys"), run: () => openSection("keys") },
		{ id: "tb-cc-about", label: "About unkernel", icon: <Triangle />, keys: menuKeys("about"), run: openAbout },
	];
	const changed = ui.optionsChanged();
	const power: MenuEntry[] = [
		...(suspended ? [{ id: "tb-resume", label: "Resume", icon: <PlayIcon />, run: ui.resume }]
			: running && KW.suspend ? [{ id: "tb-suspend", label: "Suspend", icon: <PauseIcon />, keys: menuKeys("suspend"), run: () => ui.suspend() }] : []),
		{ id: "tb-reboot", label: changed ? "Reboot to apply" : "Reboot", icon: <RebootIcon />, keys: menuKeys("reboot"), run: () => void ui.confirmReboot() },
		...(cfg.root === "initramfs" && cfg.distro ? [{ id: "tb-safe-leave", label: "Leave safe mode", icon: <LayersIcon size={13} />, run: () => void ui.safeModeToggle() }] : []),
	];

	return (
		<BarPopover id="tb-cc" label="Control Center" width={CC_W} {...props}>
			{(pick) => (
				<>
					{jauntOpen ? (
						<>
							<div className="flex min-w-0 items-center gap-2 px-3 pt-2 pb-2.5">
								<p className="flex min-w-0 flex-1 items-center gap-2 font-sans text-[12px]">
									<span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: DOT[ph] }} />
									<span className="truncate text-fg">{label}</span>
								</p>
								<button id="tb-cc-back" type="button" className="tb-btn" onClick={() => setJauntOpen(false)} title="Back">
									← Back
								</button>
							</div>
							<Sep />
							<JauntSettings onClose={() => setJauntOpen(false)} />
						</>
					) : (
						<>
							<div className="flex min-w-0 items-center gap-2 px-3 pt-2 pb-2.5">
								<p className="flex min-w-0 flex-1 items-center gap-2 font-sans text-[12px]">
									<span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: DOT[ph] }} />
									<span className="truncate text-fg">{label}</span>
									{up != null && <span className="flex-none text-[11.5px] text-faint tabular-nums" title="The guest's uptime">up {fmtUptime(up)}</span>}
								</p>
								<div role="group" aria-label="Quick settings" className="flex flex-none items-center gap-1.5">
									{tiles(pick)}
								</div>
							</div>
							<Sep />
							{apps.map((it) => it.id === "tb-cc-jaunt" ? (
								<button key={it.id} type="button" onClick={() => setJauntOpen(true)}
									className="mx-1 flex items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[12.5px] text-muted enabled:hover:bg-ink/10 enabled:hover:text-fg focus-visible:bg-ink/10 focus-visible:text-fg focus-visible:outline-none disabled:opacity-40 pointer-coarse:py-3">
									<span aria-hidden="true" className="inline-flex w-[13px] flex-none justify-center">{it.icon}</span>
									<span className="truncate">{it.label}</span>
								</button>
							) : <Item key={it.id} it={it} onPick={pick} />)}
							<Sep />
							{power.map((it) => it && <Item key={it.id ?? it.label} it={it} onPick={pick} />)}
						</>
					)}
				</>
			)}
		</BarPopover>
	);
}
