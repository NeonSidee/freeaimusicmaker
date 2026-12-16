import { onRequest as __api_admin___path___ts_onRequest } from "/home/claude/songgenerator/functions/api/admin/[[path]].ts"
import { onRequestPost as __api_e_ts_onRequestPost } from "/home/claude/songgenerator/functions/api/e.ts"

export const routes = [
    {
      routePath: "/api/admin/:path*",
      mountPath: "/api/admin",
      method: "",
      middlewares: [],
      modules: [__api_admin___path___ts_onRequest],
    },
  {
      routePath: "/api/e",
      mountPath: "/api",
      method: "POST",
      middlewares: [],
      modules: [__api_e_ts_onRequestPost],
    },
  ]