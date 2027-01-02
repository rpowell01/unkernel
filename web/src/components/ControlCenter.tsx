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
import { createKernelOn } from "../../../js/core/create-kernel.ts";
import { webPlatform } from "../../../js/web/platform.ts";
import { kernelSmpUrl, kernelUrl } from "virtual:unkernel-kernel";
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
import { snapshotCreate, snapshotRestore, snapshotList, snapshotDelete, type SnapshotInfo } from "../snapshot-integration.ts";
import { detachDataDisk } from "../data.ts";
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
export function BarPopover({ id, label, width, anchorId, kb, inside, onClose, active = true, children }: PopoverProps & {
	id: string; label: string; width: number; active?: boolean; children: (pick: (it: MenuItem) => void) => ReactNode;
}) {
	const box = useRef<HTMLDivElement>(null);
	const close = useRef(onClose);
	close.current = onClose;
	const [, relayout] = useReducer((n: number) => n + 1, 0);
	useOutsidePress((t) => !!box.current?.contains(t as Node) || inside(t), () => close.current("away"), active);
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

/** Snapshot settings row: label + input + optional right button. */
function SnapshotRow({ label, children, right }: { label: string; children?: React.ReactNode; right?: React.ReactNode }) {
	return (
		<div className="flex items-center gap-2 px-3 py-2 text-[12px]">
			<span className="w-[110px] text-faint">{label}</span>
			<div className="flex-1">{children}</div>
			{right && <div className="flex-none">{right}</div>}
		</div>
	);
}

/** Snapshot settings action button. */
function SnapshotActionBtn({ label, onClick, disabled, className = "", title }: { label: string; onClick: () => void; disabled?: boolean; className?: string; title?: string }) {
	return (
		<button type="button" onClick={onClick} disabled={disabled} title={title}
			className={`w-full text-left py-2 text-sm border border-ink rounded hover:bg-ink/5 disabled:opacity-50 disabled:hover:bg-transparent ${className}`}>
			{label}
		</button>
	);
}

/** Snapshot checkpoint/restore settings panel, rendered inside Control Center popover.
 *  Uses unkernel's native vm.snapshot() API to capture and restore guest state.
 *  Snapshots are stored in S3-compatible storage via presigned URLs.
 */
function SnapshotSettings({ onClose, setSnapshotProgress, snapshotProgress }: { onClose: () => void; setSnapshotProgress?: (p: { loaded: number; total: number } | null) => void; snapshotProgress?: { loaded: number; total: number } | null }) {
	const [api, setApi] = useState(typeof __VITE_SNAPSHOT_API__ !== "undefined" ? __VITE_SNAPSHOT_API__ : "");
	const [token, setToken] = useState(typeof __VITE_SNAPSHOT_TOKEN__ !== "undefined" ? __VITE_SNAPSHOT_TOKEN__ : "");
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
	const [snapshotName, setSnapshotName] = useState("");
	const [restoreId, setRestoreId] = useState("");
	const [configLoading, setConfigLoading] = useState(false);
	const [restoreProgress, setRestoreProgress] = useState<{ step: string; error?: string; done?: boolean } | null>(null);
	const [parallelUploads, setParallelUploads] = useState<number>(1);
	// Use the main kernel (KW.vm from boot.ts) if available, fallback to snapshotVm
	const vm = KW.vm ?? KW.snapshotVm;
	const setVm = (v: any) => { KW.snapshotVm = v; };
	const restoring = !!restoreProgress && !restoreProgress.done && !restoreProgress.error;

	const loadConfig = async () => {
		setConfigLoading(true);
		try {
			const buildApi = typeof __VITE_SNAPSHOT_API__ !== "undefined" ? __VITE_SNAPSHOT_API__ : "";
			const buildToken = typeof __VITE_SNAPSHOT_TOKEN__ !== "undefined" ? __VITE_SNAPSHOT_TOKEN__ : "";
			const metaApi = typeof import.meta.env !== "undefined" && import.meta.env.VITE_SNAPSHOT_API ? String(import.meta.env.VITE_SNAPSHOT_API) : "";
			const metaToken = typeof import.meta.env !== "undefined" && import.meta.env.VITE_SNAPSHOT_TOKEN ? String(import.meta.env.VITE_SNAPSHOT_TOKEN) : "";

			if (!api && buildApi) { setApi(buildApi); }
			if (!token && buildToken) { setToken(buildToken); }
			if (!api && metaApi) { setApi(metaApi); }
			if (!token && metaToken) { setToken(metaToken); }

			const res = await fetch(`${api || ""}/api/snapshots`, { cache: "no-store" });
			if (res.ok) {
				const data = await res.json();
				setSnapshots(data.snapshots || data);
			}
		} catch {} // best-effort; endpoint may not exist in dev
		finally { setConfigLoading(false); }
	};

	useEffect(() => {
		void loadConfig();
		// Auto-init the snapshot machine when the dialog opens if no kernel exists.
		// Prefer KW.vm (main kernel from boot.ts) over KW.snapshotVm.
		if (!KW.vm && !KW.snapshotVm) void init();
	}, []);

	const initBusy = useRef(false);
	const init = async () => {
		// Use existing main kernel if available
		if (KW.vm) {
			setVm(KW.vm);
			setStatus("Connected");
			await listSnapshots();
			return;
		}
		if (vm || initBusy.current) return;
		initBusy.current = true;
		try {
			setStatus("Initializing…");
			const platform = webPlatform(kernelUrl, kernelSmpUrl);
			const kernel = await createKernelOn(platform, {
				cpus: 1,
				memoryMiB: 512,
				cmdline: "console=hvc0 rdinit=/init",
				disks: [{ kind: "data", template: "bundled", mode: "persistent" }],
			});
			// Expose the VM on KW so snapshot create/restore can find it.
			// KW.vm is the page's own machine (boot.ts): only fill it when absent.
			// KW.dataDisk is set by boot.ts's attachDataDisk(); don't override it here.
			if (!KW.vm) KW.vm = kernel;
			setVm(kernel);
			setStatus("Connected");
			await listSnapshots();
		} catch (e: any) {
			setError(e?.message || "Init failed");
			setStatus(null);
		} finally {
			initBusy.current = false;
		}
	};

	const listSnapshots = async () => {
		try {
			console.log("[snapshot] listSnapshots: calling snapshotList()");
			const list = await snapshotList();
			console.log("[snapshot] listSnapshots: received", list.length, "snapshots:", list);
			setSnapshots(list);
			setStatus(`Found ${list.length} snapshot(s)`);
		} catch (e: any) {
			console.error("[snapshot] listSnapshots: failed:", e);
			// Server may not have snapshot endpoint yet
			setSnapshots([]);
		}
	};

	const doSnapshot = async () => {
		if (!vm) return;
		try {
			setStatus("Creating snapshot…");
			setSnapshotProgress?.({ loaded: 0, total: 0 });
			console.log("[snapshot] doSnapshot: calling snapshotCreate...");
			const info = await snapshotCreate(vm, snapshotName || `snapshot-${Date.now()}`, (loaded, total) => {
				setSnapshotProgress({ loaded, total });
			}, parallelUploads);
			console.log("[snapshot] doSnapshot: snapshotCreate returned:", info);
			setSnapshots(prev => [...prev, info]);
			setStatus("Snapshot created");
			setSnapshotProgress?.(null);
		} catch (e: any) {
			console.error("[snapshot] doSnapshot: failed:", e);
			setError(e?.message || "Snapshot failed");
			setSnapshotProgress?.(null);
			setStatus(null);
		}
	};

	const doRestore = async () => {
		if (!restoreId) return;
		setError(null);
		setRestoreProgress({ step: "Starting restore…" });
		try {
			setStatus("Restoring…");
			console.log("[snapshot] doRestore: starting restore of id=", restoreId);
			// Detach the current data disk so it can be replaced by the snapshot's disk data.
			if (vm) {
				setRestoreProgress({ step: "Detaching the current data disk…" });
				console.log("[snapshot] doRestore: detaching current data disk, KW.dataDisk=", !!KW.dataDisk);
				try {
					await detachDataDisk(KW.dataDisk ?? null);
				} catch (e) {
					console.warn("Failed to detach data disk before restore:", e);
				}
				KW.dataDisk = null;
				console.log("[snapshot] doRestore: data disk detached, KW.dataDisk set to null");
			}
			console.log("[snapshot] doRestore: calling snapshotRestore...");
			const { snap, diskIdentity } = await snapshotRestore(restoreId, (step) => {
				console.log("[snapshot] doRestore: progress:", step);
				setRestoreProgress({ step });
			});
			console.log("[snapshot] doRestore: snapshotRestore returned, snap.disks=", snap.disks?.length ?? 0, "disks, diskIdentity=", diskIdentity);
			for (const d of snap.disks ?? []) {
				console.log("[snapshot] doRestore: disk[", d.name, "]: identity=", d.identity, "gen=", d.gen);
			}
			// snap.disks is kept intact: snapshotRestore imported the data disk
			// and fixed up its gen/uid to match, so snapshotDiskMismatch() will pass.
			const hasDataDisk = (snap.disks?.length ?? 0) > 0;
			console.log("[snapshot] doRestore: hasDataDisk=", hasDataDisk);
			setRestoreProgress({ step: "Starting the restored machine…" });
			const platform = webPlatform(kernelUrl, kernelSmpUrl);
			const isSmp = (snap.cpus ?? 1) > 1;
			const distroUrl = snap.disks?.[0]?.name;
			const kernel = await createKernelOn(platform, {
				cpus: snap.cpus ?? 1,
				memoryMiB: 512,
				cmdline: "console=hvc0 rdinit=/init",
				display: true,
				distro: distroUrl,
				disks: [{ kind: "data", template: "bundled", mode: "persistent", backend: "idb", diskIdentity }],
				restore: snap,
				worker: isSmp,
			});
			console.log("[snapshot] doRestore: createKernelOn completed, kernel=", !!kernel);
			setVm(kernel);
			setStatus("Restored from snapshot");
			await listSnapshots();
			// Reboot the page so the page's own machine boots from the restored data disk.
			setRestoreProgress({ step: "Restore complete — rebooting to activate the restored disk…", done: true });
			setStatus("Restore complete — rebooting…");
			setTimeout(() => { KW.ui?.reboot(); }, 1500);
		} catch (e: any) {
			console.error("[snapshot] doRestore: failed:", e);
			const msg = e?.message || "Restore failed";
			setError(msg);
			setRestoreProgress({ step: "Restore failed", error: msg });
			setStatus(null);
		}
	};

	const doDeleteSnapshot = async (id: string) => {
		if (!vm) return;
		console.log("[snapshot] ControlCenter: Starting delete for id:", id);
		try {
			console.log("[snapshot] ControlCenter: Calling snapshotDelete");
			await snapshotDelete(id);
			console.log("[snapshot] ControlCenter: snapshotDelete succeeded, refreshing list");
			await listSnapshots();
			console.log("[snapshot] ControlCenter: List refreshed after delete");
			setStatus("Snapshot deleted");
		} catch (e: any) {
			console.error("[snapshot] ControlCenter: doDeleteSnapshot FAILED:", e);
			const msg = e?.message || "Delete failed";
			setError(msg);
		}
	};

	return (
		<div className="flex flex-col gap-1">
			<div className="px-3 pt-2 pb-1">
				<h2 className="text-sm font-semibold">Snapshot checkpoint/restore</h2>
				<p className="text-xs text-faint mt-0.5">
					Capture and restore the running guest state using unkernel snapshots.
				</p>
				<div className="flex items-center gap-1.5 mt-1">
					{vm ? (
						<>
							<span className="size-2 flex-none rounded-full bg-green-500" aria-hidden="true" />
							<span className="text-[11px] text-ok">Machine initialized</span>
						</>
					) : (
						<>
							<span className="size-2 flex-none rounded-full bg-muted" aria-hidden="true" />
							<span className="text-[11px] text-muted">Machine not initialized</span>
						</>
					)}
				</div>
			</div>
			<SnapshotRow label="Snapshot API">
				<input id="snapshot-api-url" type="text" value={api} onChange={(e) => setApi(e.target.value)}
					placeholder="https://unkernel.sslip.mywire.org"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</SnapshotRow>
			<SnapshotRow label="Access token">
				<input id="snapshot-owner-token" type="password" value={token} onChange={(e) => setToken(e.target.value)}
					placeholder="••••••••"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</SnapshotRow>
			<SnapshotRow label="Snapshot name">
				<input id="snapshot-name" type="text" value={snapshotName} onChange={(e) => setSnapshotName(e.target.value)}
					placeholder="my-checkpoint"
					className="w-full text-xs border border-ink rounded px-1 py-1 bg-white/90"
					style={{ minHeight: "24px", display: "block", borderColor: "var(--color-ink)" }} />
			</SnapshotRow>
			<div className="px-3 py-2 flex items-center gap-2">
				<button type="button" onClick={init} disabled={!!vm}
					className="text-left py-1.5 text-sm hover:bg-black/5 rounded flex-1">
					Init machine
				</button>
				<button type="button" onClick={loadConfig} disabled={configLoading}
					className="text-left py-1.5 text-xs hover:bg-black/5 rounded px-2">
					Load config
				</button>
			</div>
			{status && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-ok)" }}>{status}</div>}
			{error && <div className="px-3 py-1 text-[11px]" style={{ color: "var(--color-err)" }}>{error}</div>}
			{snapshotProgress && (
				<div className="px-3 py-2">
					<div className="flex items-center gap-1.5 mb-1">
						<span className="text-[10px] text-faint">Uploading snapshot…</span>
						<span className="text-[10px] text-faint ml-auto">
							{Math.round((snapshotProgress.loaded / snapshotProgress.total) * 100)}%
						</span>
					</div>
					<div className="w-full h-1 bg-ink/10 rounded-full overflow-hidden">
						<div className="h-full bg-ok rounded-full transition-all duration-100"
							style={{ width: `${(snapshotProgress.loaded / snapshotProgress.total) * 100}%` }}></div>
					</div>
				</div>
			)}
			{restoreProgress && (
				<div className="px-3 py-2" aria-live="polite">
					<div className="flex items-center gap-1.5">
						{restoreProgress.error ? (
							<>
								<span className="text-[11px]" style={{ color: "var(--color-err)" }}>✕</span>
								<span className="text-[11px]" style={{ color: "var(--color-err)" }}>
									{restoreProgress.step}: {restoreProgress.error}
								</span>
							</>
						) : restoreProgress.done ? (
							<>
								<span className="text-[11px]" style={{ color: "var(--color-ok)" }}>✓</span>
								<span className="text-[11px]" style={{ color: "var(--color-ok)" }}>{restoreProgress.step}</span>
							</>
						) : (
							<>
								<span className="inline-block size-3 flex-none animate-spin rounded-full border-2 border-ink/20 border-t-ink" aria-hidden="true" />
								<span className="text-[11px] text-faint">{restoreProgress.step}</span>
							</>
						)}
					</div>
				</div>
			)}
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Snapshots</h3>
				<div className="mb-2">
					<label className="text-[10px] text-faint mb-0.5 block">Parallel upload streams</label>
					<input type="number" value={parallelUploads} onChange={(e) => setParallelUploads(Math.max(1, Math.min(16, parseInt(e.target.value) || 1)))}
						min="1" max="16" className="w-full text-xs border rounded px-1 py-1" title="Number of parallel upload streams (default 1)" />
				</div>
				<SnapshotActionBtn label="Create snapshot" onClick={doSnapshot} disabled={!vm} title="Park the guest and save its full state (CPU, memory, devices)" />
				<SnapshotActionBtn label="Refresh list" onClick={listSnapshots} disabled={!vm} title="Reload snapshot list from server" />
				{snapshots.length > 0 && (
					<ul className="space-y-1 mt-2">
						{snapshots.map((cp) => (
							<li key={cp.id} className="flex items-center gap-2 px-1 py-1 text-xs border rounded bg-white/90 cursor-pointer hover:bg-ink/5"
								title={cp.label}
								onClick={() => setRestoreId(cp.id)}>
								<span className="min-w-[80px] truncate">{cp.label}</span>
								<input type="text" value={cp.id} readOnly className="flex-1 text-xs border-none bg-transparent" onClick={(e) => (e.target as HTMLInputElement).select()} />
								<button type="button" onClick={() => doDeleteSnapshot(cp.id)} title="Delete this snapshot" className="px-2 py-0.5 text-[10px] text-red-600 hover:bg-red-50 rounded border border-red-200">Delete</button>
							</li>
						))}
					</ul>
				)}
				{snapshots.length === 0 && (
					<div className="px-1 py-0.5 text-[10px] text-faint">No snapshots yet. Create one above.</div>
				)}
			</div>
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Restore from snapshot</h3>
				<input type="text" value={restoreId} onChange={(e) => setRestoreId(e.target.value)}
					placeholder="snapshot-id" className="w-full text-xs border rounded px-1 py-1" />
				<SnapshotActionBtn label="Restore" onClick={doRestore} disabled={!restoreId || restoring} />
			</div>
			<div className="px-3 pt-2 border-t border-ink/10">
				<h3 className="text-xs font-semibold mb-1">Reset data disk</h3>
				<p className="text-[10px] text-faint mb-1">Forget the saved data disk (the next boot starts from the template), then reload.</p>
				<SnapshotActionBtn label="Reset Unkernel to Default" onClick={async () => { await KW.resetData(); }} />
			</div>
			<div className="px-3 pt-2 pb-2">
				<SnapshotActionBtn label="Close" onClick={onClose} className="w-full" />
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
	const [snapshotOpen, setSnapshotOpen] = useState(false);
	const [snapshotProgress, setSnapshotProgress] = useState<{ loaded: number; total: number } | null>(null);
	const uploading = snapshotProgress !== null;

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
		{ id: "tb-cc-snapshot", label: "Snapshot checkpoint", icon: <span className="font-mono text-[10px]">📸</span>, run: () => setSnapshotOpen(true) },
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
		<BarPopover id="tb-cc" label="Control Center" width={CC_W} active={!uploading} {...props}>
			{(pick) => (
				<>
					{snapshotOpen ? (
						<>
							<div className="flex min-w-0 items-center gap-2 px-3 pt-2 pb-2.5">
								<p className="flex min-w-0 flex-1 items-center gap-2 font-sans text-[12px]">
									<span aria-hidden="true" className="size-2 flex-none rounded-full" style={{ background: DOT[ph] }} />
									<span className="truncate text-fg">{label}</span>
								</p>
								<button id="tb-cc-back" type="button" className="tb-btn" onClick={() => setSnapshotOpen(false)} title="Back">
									← Back
								</button>
							</div>
							<Sep />
							<SnapshotSettings onClose={() => setSnapshotOpen(false)} setSnapshotProgress={setSnapshotProgress} snapshotProgress={snapshotProgress} />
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
							{apps.map((it) => it.id === "tb-cc-snapshot" ? (
								<button key={it.id} type="button" onClick={() => setSnapshotOpen(true)}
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
