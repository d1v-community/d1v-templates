import { createRequestHandler } from "@remix-run/node";
import * as build from "../build/server/index.js";
const handle = createRequestHandler(build, "production");
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/build/") || (url.pathname === "/app" || url.pathname.startsWith("/app/")) || /\.[^/]+$/.test(url.pathname)) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
      if ((url.pathname === "/app" || url.pathname.startsWith("/app/")) && !/\.[^/]+$/.test(url.pathname))
        return env.ASSETS.fetch(new Request(new URL("/app/index.html", url), request));
    }
    return handle(request, { cloudflare: { env, ctx } });
  },
};
