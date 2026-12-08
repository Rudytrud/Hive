/**
 * Hive cron trigger (Cloudflare Worker, free plan). It holds no keys and does no chain work: on a schedule it
 * calls the deployment's /api/cron/* routes, which run one keeper pass or one indexer pass.
 *
 * Secrets (wrangler secret put / API): CRON_SECRET (same value as the deployment's CRON_SECRET) and, for a
 * Vercel Preview behind Deployment Protection, VERCEL_BYPASS (the project's "Protection Bypass for Automation").
 * Var: TARGET_URL, e.g. https://hive-launchpad-git-functional-<team>.vercel.app
 */
const ROUTES = {
  "* * * * *": ["/api/cron/indexer"],
  "*/2 * * * *": ["/api/cron/keeper"],
};

async function call(env, path) {
  const headers = { authorization: `Bearer ${env.CRON_SECRET}` };
  if (env.VERCEL_BYPASS) headers["x-vercel-protection-bypass"] = env.VERCEL_BYPASS;
  const started = Date.now();
  try {
    const url = new URL(path, env.TARGET_URL);
    if (url.protocol !== "https:") throw new Error("TARGET_URL must be https");
    // Never follow redirects: the bypass header must not reach another origin. A redirect is a failed tick.
    const res = await fetch(url, { method: "POST", headers, redirect: "manual" });
    const body = (await res.text()).slice(0, 300);
    console.log(JSON.stringify({ path, status: res.status, ms: Date.now() - started, body }));
  } catch (err) {
    console.log(JSON.stringify({ path, error: String(err), ms: Date.now() - started }));
  }
}

export default {
  async scheduled(event, env, ctx) {
    for (const path of ROUTES[event.cron] ?? []) ctx.waitUntil(call(env, path));
  },
  // No public HTTP surface.
  async fetch() {
    return new Response("not found", { status: 404 });
  },
};
