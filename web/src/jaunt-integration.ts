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
//   import { jauntInit } from "./jaunt-integration";
//   const machine = await jauntInit({ token, cpus: 1, memMiB: 512 });
//   const link = await machine.save({ label: "before-change" });
//   const restored = await jauntInit({ token }).then(m => m.restore(link));
//
// Requirements:
// - Jaunt server running (e.g., http://127.0.0.1:8787)
// - Owner token for authentication (VITE_JAUNT_TOKEN)
// - Browser with WebAssembly JSPI support

import { createKernelOn, type CreateKernelOptions } from "./kw.ts";
import { webPlatform } from "./sdk.ts";
import { Jaunt, wasmCodec, type Codec } from "@jauntsh/sdk";

// Jaunt server configuration
// Environment variables: VITE_JAUNT_API and VITE_JAUNT_TOKEN
// These are set by the user when deploying. Vite makes variables starting
// with VITE_ available to the client side.
const JAUNT_API = import.meta.env.VITE_JAUNT_API || "http://127.0.0.1:8787";
const JAUNT_TOKEN = import.meta.env.VITE_JAUNT_TOKEN || "";

/**
 * Initialize jaunt with the given options.
 * Creates a kernel, attaches it to the jaunt server, and returns a JauntMachine.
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

  // Create the platform with the kernel factory
  const platform = webPlatform(
    (opts: CreateKernelOptions) => createKernelOn(undefined, opts),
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
      module: "/va-host.wasm",
    } : undefined
  );

  // Create the kernel
  const kernel = await createKernelOn(undefined, {
    cpus: opts.cpus || 1,
    memMiB: opts.memMiB || 512,
  });

  // Create jaunt instance
  const jaunt = new Jaunt({
    apiUrl: JAUNT_API,
    token: token,
    createKernel: (opts: CreateKernelOptions) => createKernelOn(undefined, opts),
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