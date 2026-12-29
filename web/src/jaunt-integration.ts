// Jaunt Integration for unkernel Web Front-end
// ============================================
//
// This module integrates the jaunt checkpoint/restore functionality
// with the unkernel web front-end. It provides:
// - Checkpoint a running guest (machine.save())
// - Share checkpoints via independent links (machine.share())
// - List and manage checkpoints (machine.checkpoints())
// - Rollback to a previous checkpoint (machine.rollback())
// - Restore a guest from a share/machine link (jaunt.resumeMachine())
//
// Usage:
//   import { jauntInit } from "./jaunt-integration";
//   const machine = await jauntInit({ token, cpus: 1, memMiB: 512 });
//   const link = await machine.save({ label: "before-change" });
//   const { link: shareLink } = await machine.share({ label: "before-change" });
//
// Requirements:
// - Jaunt server running (e.g., http://127.0.0.1:8787)
// - Owner token for authentication (VITE_JAUNT_TOKEN)
// - Browser with WebAssembly JSPI support
//
// NOTE: Restore from link (jaunt.resumeMachine()) creates a new machine
// from the checkpoint snapshot. In the browser, the kernel restoration
// from snapshot depends on createKernelOn() properly applying the
// snapshot's memory and disk state. If the restored guest doesn't match
// the checkpointed state, this is a kernel-level limitation, not an
// integration bug.

import { createKernelOn, type CreateKernelOptions } from "../../js/core/create-kernel.ts";
import { webPlatform } from "../../js/web/platform.ts";
import { Jaunt, wasmCodec, type Codec } from "@jauntsh/sdk";
import { kernelUrl, glUrl, vkShaderUrl } from "virtual:unkernel-kernel";

// Jaunt server configuration
// Environment variables: VITE_JAUNT_API and VITE_JAUNT_TOKEN
// These are set by the user when deploying. Vite's define plugin replaces
// __VITE_JAUNT_API__ and __VITE_JAUNT_TOKEN__ at build time.
const JAUNT_API = (typeof __VITE_JAUNT_API__ !== "undefined" ? __VITE_JAUNT_API__ : "http://127.0.0.1:8787");
const JAUNT_TOKEN = (typeof __VITE_JAUNT_TOKEN__ !== "undefined" ? __VITE_JAUNT_TOKEN__ : "");

/**
 * Initialize jaunt with the given options.
 * Creates a kernel, attaches it to the jaunt server, and returns a JauntMachine.
 * Each call creates a fresh machine — checkpoints are tied to this machine's
 * lease. Use machine.share() for links that work after closing the tab.
 */
export async function jauntInit(opts: {
	owner: string;
	token?: string;
	apiUrl?: string;
	cpus?: number;
	memMiB?: number;
	distro?: string;
	gl?: boolean;
	vk?: boolean;
	va?: boolean;
	worker?: boolean;
}): Promise<JauntMachine> {
	const token = opts.token || JAUNT_TOKEN;
	const apiUrl = opts.apiUrl || JAUNT_API;
	if (!token) {
		throw new Error("Jaunt owner token is required. Set VITE_JAUNT_TOKEN environment variable.");
	}

	// Create the platform with the kernel factory
	const platform = webPlatform(
		kernelUrl,
		opts.gl ? { module: glUrl } : undefined,
		opts.vk ? {
			shaderWasm: vkShaderUrl!,
			load: async () => {
				const [host, shader] = await Promise.all([
					import("../../js/core/vk-host.ts"),
					import("../../js/core/vk-shader.ts")
				]);
				return { VkRenderer: host.VkRenderer, loadVkShader: shader.loadVkShader };
			},
		} : undefined,
		opts.va ? {
			module: "/va-host.wasm",
		} : undefined
	);

	// Create the kernel
	const kernel = await createKernelOn(platform, {
		cpus: opts.cpus || 1,
		memMiB: opts.memMiB || 512,
	});

	// Create jaunt instance
	const jaunt = new Jaunt({
		apiUrl: apiUrl,
		token: token,
		createKernel: (opts: CreateKernelOptions) => createKernelOn(platform, opts),
		kernel,
		codec: wasmCodec(),
	});

	// Attach the kernel to jaunt
	const machine = await jaunt.attach(kernel, {
		name: `unkernel-${Date.now()}`,
		runtime: undefined, // Will use bundled runtime
	});

	return {
		kernel,
		jaunt,
		machine,
		platform,
		async save(opts: { label: string; stop?: boolean }) {
			return await machine.save(opts);
		},
		async restore(link: string) {
			return await jaunt.resumeMachine(link);
		},
		async share(opts: { label?: string; expiresInMs?: number }) {
			return await machine.share(opts);
		},
		async checkpoints() {
			return await machine.checkpoints();
		},
		async rollback(opts: { label?: string; seq?: number }) {
			return await machine.rollback(opts);
		},
		async stop() {
			return await machine.stop();
		},
	};
}

/**
 * Restore a Jaunt machine from a share/machine link.
 * Creates a Jaunt instance without a pre-built kernel — resumeMachine()
 * creates the kernel from the checkpoint snapshot via the createKernel
 * factory. The restored machine boots from the checkpointed state.
 *
 * NOTE: In the browser, filesystem restoration depends on createKernelOn()
 * properly applying the snapshot's memory and disk state. If the restored
 * guest doesn't match the checkpointed state, this is a kernel-level
 * limitation (js/core/instance.ts bootLocalKernel()), not an integration
 * bug.
 */
export async function jauntRestore(opts: {
	link: string;
	token?: string;
	apiUrl?: string;
}): Promise<void> {
	const token = opts.token || JAUNT_TOKEN;
	const apiUrl = opts.apiUrl || JAUNT_API;
	if (!token) {
		throw new Error("Jaunt owner token is required. Set VITE_JAUNT_TOKEN environment variable.");
	}

	const jaunt = new Jaunt({
		apiUrl: apiUrl,
		token: token,
		createKernel: (opts: CreateKernelOptions) => createKernelOn(webPlatform(kernelUrl), opts),
		codec: wasmCodec(),
	});

	await jaunt.resumeMachine(opts.link);
}

/** Jaunt machine interface */
export interface JauntMachine {
	kernel: any;
	jaunt: Jaunt;
	machine: any;
	platform: any;
	save: (opts: { label: string; stop?: boolean }) => Promise<any>;
	restore: (link: string) => Promise<any>;
	share: (opts?: { label?: string; expiresInMs?: number }) => Promise<any>;
	checkpoints: () => Promise<any[]>;
	rollback: (opts: { label?: string; seq?: number }) => Promise<any>;
	stop: () => Promise<void>;
}

/**
 * URL parameters for jaunt operations
 * These can be appended to the page URL to enable jaunt features
 */
export const jauntUrlParams = {
	checkpoint: "checkpoint",
	restore: "restore",
	share: "share",
};

/**
 * Check if jaunt is available on the current page
 */
export function jauntAvailable(): boolean {
	return typeof window !== "undefined" && (
		window.location.search.includes("jaunt=") ||
		navigator.userAgent.includes("Jaunt")
	);
}