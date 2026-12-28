// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// /api/jaunt-config: returns the Jaunt API URL and owner token from the
// server's runtime environment (Coolify sets these as runtime env vars), so
// the client can pre-populate JauntSettings without relying on build-time
// Vite define args that Coolify may not pass as Docker build args.
import { defineHandler } from "nitro";

export default defineHandler(() => {
	const apiUrl = process.env.VITE_JAUNT_API ?? process.env.JAUNT_API ?? "";
	const token = process.env.VITE_JAUNT_TOKEN ?? process.env.JAUNT_TOKEN ?? "";
	return new Response(JSON.stringify({ apiUrl, token }), {
		status: 200,
		headers: { "content-type": "application/json" },
	});
});
