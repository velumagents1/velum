const MONTRA = "https://api.montramarkets.xyz";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function handleLaunch(request, path) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const type = (request.headers.get("content-type") || "").split(";")[0].trim();
  let body, target;
  if (path === "/api/launch/image") {
    if (!IMAGE_TYPES.includes(type)) return json({ error: "PNG, JPEG, WebP or GIF only" }, 415);
    body = await request.arrayBuffer();
    if (!body.byteLength || body.byteLength > 2 * 1024 * 1024) return json({ error: "Image must be under 2 MB" }, 413);
    target = "/api/metadata/image";
  } else if (path === "/api/launch/metadata") {
    if (type !== "application/json") return json({ error: "JSON only" }, 415);
    body = await request.text();
    if (body.length > 8192) return json({ error: "Metadata too large" }, 413);
    target = "/api/metadata";
  } else return json({ error: "Not found" }, 404);
  const r = await fetch(MONTRA + target, { method: "POST", headers: { "content-type": type, "x-forwarded-for": request.headers.get("cf-connecting-ip") || "" }, body });
  return new Response(await r.text(), { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
