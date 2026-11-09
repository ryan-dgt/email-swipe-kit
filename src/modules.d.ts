// Agent prompt and brand files are bundled as plain text (wrangler "Text" rule / esbuild text loader).
declare module "*.md" {
  const text: string;
  export default text;
}

// Secrets (pushed by setup-secrets.sh from .env) and the optional test override. Declared here so
// the project typechecks on a fresh clone, before any .env exists for `wrangler types` to read.
interface Env {
  ANTHROPIC_API_KEY: string;
  NOTION_TOKEN: string;
  INGEST_KEY: string;
  VIEW_SIGNING_KEY: string;
  BATCH_POLL_SECONDS?: string;
}
