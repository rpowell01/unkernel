// Jaunt Integration for unkernel Web Front-end
// ============================================
//
// This module integrates the jaunt checkpoint/restore functionality
// with the unkernel web front-end. It provides:
// - Checkpoint a running guest
// - Restore a guest from a link
// - Share checkpoints with others
// - List and manage checkpoints
//
// Usage:
//   import { jaunt } from "./jaunt-integration";
//   const machine = await jaunt.init({ createKernel, token });
//   const link = await machine.save({ label: "before-change" });
//   const restored = await machine.restore(link);
//
// Requirements:
// - Jaunt server running (e.g., http://127.0.0.1:8787)
// - Owner token for authentication
// - createKernel function from unkernel SDK
// - Browser with WebAssembly JSPI support

import { createKernelOn, type CreateKernelOptions } from "./kw.ts";
import { webPlatform } from "./sdk.ts";
import { createKernel } from "virtual:unkernel-kernel";

// Jaunt server configuration
// Environment variables: VITE_JAUNT_API and VITE_JAUNT_TOKEN
// These are set by the user when deploying. Vite makes variables starting
// with VITE_ available to the client side.
const JAUNT_API = import.meta.env.VITE_JAUNT_API || "http://127.0.0.1:8787";
const JAUNT_TOKEN = import.meta.env.VITE_JAUNT_TOKEN || "";

/**
 * Initialize jaunt with the given options.
 * This sets up the connection to the jaunt server and creates a kernel.
 */
export async function jauntInit(opts: {
  owner: string;
  token?: string;
  cpus?: number;
  memMiB?: number;
  distro?: string;
  gl?: boolean;
  vk?: boolean;
  va?: boolean;
  worker?: boolean;
}): Promise<JauntMachine> {
  const token = opts.token || JAUNT_TOKEN;
  if (!token) {
    throw new Error("Jaunt owner token is required. Set VITE_JAUNT_TOKEN environment variable.");
  }

  // Create the unkernel kernel
  const platform = webPlatform(
    createKernelOn(platform, {}),
    opts.gl ? { module: "/virgl.wasm" } : undefined,
    opts.vk ? {
      shaderWasm: "/kwvk-naga.wasm",
      load: async () => {
        const [host, shader] = await Promise.all([
          import("/js/core/vk-host.ts"),
          import("/js/core/vk-shader.ts")
        ]);
        return { VkRenderer: host.VkRenderer, loadVkShader: shader.loadVkShader };
      },
    } : undefined,
    opts.va ? {
      module: "/va-host.wasm", // Would need to be fetched
    } : undefined
  );

  const kernel = await createKernel({ cpus: opts.cpus || 1, memMiB: opts.memMiB || 512 });

  // Create jaunt instance
  const jaunt = new (await import("@jauntsh/sdk)).Jaunt({
    apiUrl: JAUNT_API,
    token: token,
    createKernel: (opts: any) => createKernelOn(platform, opts),
    kernel,
    codec: (await import("@jauntsh/sdk")).nodeCodec,
  });

  return {
    kernel,
    jaunt,
    platform,
    async save(opts: { label: string; stop?: boolean }) {
      return await jaunt.saveMachine(opts);
    },
    async restore(link: string) {
      return await jaunt.resumeMachine(link);
    },
    async share(opts: { label: string }) {
      return await jaunt.shareMachine(opts);
    },
    async checkpoints() {
      return await jaunt.machineCheckpoints();
    },
    async rollback(opts: { label: string }) {
      return await jaunt.rollbackMachine(opts);
    },
  };
}

/** Jaunt machine interface */
export interface JauntMachine {
  kernel: any;
  jaunt: any;
  platform: any;
  save: (opts: { label: string; stop?: boolean }) => Promise<any>;
  restore: (link: string) => Promise<any>;
  share: (opts: { label: string }) => Promise<any>;
  checkpoints: () => Promise<any[]>;
  rollback: (opts: { label: string }) => Promise<any>;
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
  return typeof window !== "undefined" && 
    window.location.search.includes("?jaunt=") ||
    navigator.userAgent.includes("Jaunt");
}