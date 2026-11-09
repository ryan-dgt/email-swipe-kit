// Find or create the brand an email belongs to. Several emails from a brand new to the inbox
// can arrive together (a backfill, a welcome email plus its confirmation), so creation is guarded
// by a short claim in R2: one Workflow creates the Notion page, the others retry and find it.
import { createBrand, findBrand, type NotionEnv } from "./notion";
import type { ParsedEmail } from "./mime";

export interface BrandRef {
  id: string;
  url: string;
  name: string;
  /** The display-name guess the brand was created with (Claude may tidy it once). */
  guessName: string;
  created: boolean;
}

const recKey = (key: string) => `brands/${encodeURIComponent(key)}.json`;
const claimKey = (key: string) => `brands/${encodeURIComponent(key)}.claim`;

export async function resolveBrand(env: NotionEnv, store: R2Bucket, meta: ParsedEmail, me: string): Promise<BrandRef> {
  const cached = await store.get(recKey(meta.brandKey));
  if (cached) return { ...(await cached.json<BrandRef>()), created: false };

  const save = async (b: BrandRef) => {
    await store.put(recKey(meta.brandKey), JSON.stringify({ ...b, created: false }), { httpMetadata: { contentType: "application/json" } });
    return b;
  };
  const found = await findBrand(env, meta.brandKey);
  if (found) return save({ id: found.id, url: found.url, name: found.name, guessName: meta.brandGuess, created: false });

  const claim = await store.get(claimKey(meta.brandKey));
  if (claim) {
    const c = await claim.json<{ by: string; at: number }>();
    if (c.by !== me && Date.now() - c.at < 90_000) throw new Error(`brand ${meta.brandKey} is being created by another email; retrying`);
  }
  await store.put(claimKey(meta.brandKey), JSON.stringify({ by: me, at: Date.now() }));
  await new Promise((r) => setTimeout(r, 2500));
  const mine = await store.get(claimKey(meta.brandKey));
  if ((await mine?.json<{ by: string }>())?.by !== me) throw new Error(`lost the claim on brand ${meta.brandKey}; retrying`);

  const again = await findBrand(env, meta.brandKey);
  if (again) return save({ id: again.id, url: again.url, name: again.name, guessName: meta.brandGuess, created: false });
  const b = await createBrand(env, {
    name: meta.brandGuess,
    key: meta.brandKey,
    website: meta.sharedSender ? "" : `https://${meta.rootDomain}`,
    esp: meta.esp,
  });
  await save({ id: b.id, url: b.url, name: b.name, guessName: meta.brandGuess, created: true });
  await store.delete(claimKey(meta.brandKey));
  return { id: b.id, url: b.url, name: b.name, guessName: meta.brandGuess, created: true };
}
