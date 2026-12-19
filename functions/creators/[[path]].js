// Brand directory: https://brandzy.app/creators
//
// Brands browse creators who run their page on Brandzy, by niche, city and platform, and send an
// inquiry through the creator's own "Work with me" form (it lands in the creator's Brandzy inbox).
//
//   /creators                    everyone listed (?q= search, ?platform= instagram / youtube ...)
//   /creators/<niche>            one niche, e.g. /creators/fashion
//   /creators/city/<city>        one city, e.g. /creators/city/hyderabad
//   /creators/sitemap.xml        the directory pages, for search engines
//
// Listed: published pages with the inquiry form on, unless the creator switched
// "List me in the brand directory" off (creators.in_directory).

import { rest, esc, jsonLd, money, followers, NOINDEX_USERNAMES } from "../[slug].js";

const SITE = "https://brandzy.app";
const SLUG_RE = /^[a-z0-9-]{1,60}$/;
// A niche or city page needs this many creators to be worth a search result of its own.
const MIN_FOR_INDEX = 2;

const PLATFORMS = {
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
};

export async function onRequest(context) {
  const { request, params } = context;
  if (request.method !== "GET" && request.method !== "HEAD") return context.next();
  const path = (Array.isArray(params.path) ? params.path : params.path ? [params.path] : []).map((p) => String(p).toLowerCase());

  if (path.length === 1 && path[0] === "sitemap.xml") return sitemap();

  let filter = { kind: "all" };
  if (path.length === 1 && SLUG_RE.test(path[0])) filter = { kind: "niche", slug: path[0] };
  else if (path.length === 2 && path[0] === "city" && SLUG_RE.test(path[1])) filter = { kind: "city", slug: path[1] };
  else if (path.length > 0) return context.next();

  let creators;
  try {
    creators = await listed();
  } catch (err) {
    return new Response("Brandzy is busy right now. Please try again in a minute.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "120", "Cache-Control": "no-store" },
    });
  }

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 60);
  const platform = (url.searchParams.get("platform") || "").toLowerCase();
  const html = render(creators, filter, q, PLATFORMS[platform] ? platform : "");
  if (html === null) return context.next();
  return new Response(request.method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// ---------- data ----------

async function listed() {
  const [rows, stats] = await Promise.all([
    rest(
      "creators?select=id,username,name,niche,location,primary_platform,avatar_url,pitch_tagline,currency," +
        "show_rate_card,rate_card_reel,rate_card_post,rate_card_video,rate_card_story" +
        "&in_directory=eq.true&show_inquiry_form=eq.true&is_public=eq.true&order=username.asc&limit=5000"
    ),
    rest("social_stats?follower_count=gt.0&select=creator_id,platform,follower_count&limit=20000").catch(() => []),
  ]);
  const byCreator = new Map();
  for (const s of stats || []) {
    if (!byCreator.has(s.creator_id)) byCreator.set(s.creator_id, []);
    byCreator.get(s.creator_id).push(s);
  }
  return (rows || [])
    .filter((c) => c.username && !NOINDEX_USERNAMES.has(String(c.username).toLowerCase()))
    .map((c) => {
      const st = (byCreator.get(c.id) || []).sort((a, b) => Number(b.follower_count) - Number(a.follower_count));
      const rates = c.show_rate_card
        ? [c.rate_card_reel, c.rate_card_post, c.rate_card_video, c.rate_card_story].map(Number).filter((v) => v > 0)
        : [];
      return {
        username: c.username,
        name: (c.name || "").trim() || c.username,
        niche: (c.niche || "").trim(),
        nicheTags: nicheTags(c.niche),
        city: cityOf(c.location),
        location: (c.location || "").trim(),
        tagline: (c.pitch_tagline || "").trim(),
        avatar: c.avatar_url && /^https:\/\//.test(c.avatar_url) ? c.avatar_url : "",
        stats: st,
        platforms: new Set([...st.map((s) => platformKey(s.platform)), platformKey(c.primary_platform)].filter(Boolean)),
        total: st.reduce((t, s) => t + Number(s.follower_count), 0),
        fromRate: rates.length ? Math.min(...rates) : 0,
        currency: c.currency || "INR",
      };
    })
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
}

export function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** "Tech & gadgets, Education" -> [{slug:"tech", label:"Tech"}, {slug:"gadgets"...}, {slug:"education"...}] */
function nicheTags(niche) {
  const seen = new Set();
  return String(niche || "")
    .split(/[,/&|+;]|\band\b/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 40)
    .map((t) => ({ slug: slugify(t), label: t.charAt(0).toUpperCase() + t.slice(1) }))
    .filter((t) => t.slug && !seen.has(t.slug) && seen.add(t.slug));
}

/** "Hyderabad, Telangana" -> {slug:"hyderabad", label:"Hyderabad"} */
function cityOf(location) {
  const label = String(location || "").split(",")[0].trim();
  const slug = slugify(label);
  return slug ? { slug, label } : null;
}

function platformKey(p) {
  const k = String(p || "").toLowerCase().replace(/[^a-z]/g, "");
  if (k === "twitter") return "x";
  return PLATFORMS[k] ? k : "";
}

/** Niches and cities with their counts, most common first. */
function facets(creators) {
  const niches = new Map();
  const cities = new Map();
  for (const c of creators) {
    for (const t of c.nicheTags) {
      const n = niches.get(t.slug) || { ...t, count: 0 };
      n.count++;
      niches.set(t.slug, n);
    }
    if (c.city) {
      const n = cities.get(c.city.slug) || { ...c.city, count: 0 };
      n.count++;
      cities.set(c.city.slug, n);
    }
  }
  const order = (a, b) => b.count - a.count || a.label.localeCompare(b.label);
  return { niches: [...niches.values()].sort(order), cities: [...cities.values()].sort(order) };
}

// ---------- sitemap ----------

async function sitemap() {
  let creators;
  try {
    creators = await listed();
  } catch (err) {
    return new Response("", { status: 503, headers: { "Retry-After": "300" } });
  }
  const { niches, cities } = facets(creators);
  const urls = [`${SITE}/creators`]
    .concat(niches.filter((n) => n.count >= MIN_FOR_INDEX).map((n) => `${SITE}/creators/${n.slug}`))
    .concat(cities.filter((n) => n.count >= MIN_FOR_INDEX).map((n) => `${SITE}/creators/city/${n.slug}`));
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${esc(u)}</loc><changefreq>daily</changefreq></url>`).join("\n") +
    `\n</urlset>\n`;
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}

// ---------- page ----------

function render(all, filter, q, platform) {
  const { niches, cities } = facets(all);
  let label = "";
  let shown = all;
  if (filter.kind === "niche") {
    const n = niches.find((x) => x.slug === filter.slug);
    if (!n) return null;
    label = n.label;
    shown = all.filter((c) => c.nicheTags.some((t) => t.slug === filter.slug));
  } else if (filter.kind === "city") {
    const n = cities.find((x) => x.slug === filter.slug);
    if (!n) return null;
    label = n.label;
    shown = all.filter((c) => c.city && c.city.slug === filter.slug);
  }
  const facetCount = shown.length;
  if (platform) shown = shown.filter((c) => c.platforms.has(platform));
  if (q) {
    const needle = q.toLowerCase();
    shown = shown.filter((c) =>
      [c.name, c.username, c.niche, c.location, c.tagline].some((v) => String(v).toLowerCase().includes(needle))
    );
  }

  const basePath = filter.kind === "niche" ? `/creators/${filter.slug}` : filter.kind === "city" ? `/creators/city/${filter.slug}` : "/creators";
  const canonical = SITE + basePath;
  const title =
    filter.kind === "niche"
      ? `${label} creators for brand collaborations · Brandzy`
      : filter.kind === "city"
        ? `Creators in ${label} for brand collaborations · Brandzy`
        : "Find creators for brand collaborations · Brandzy creator directory";
  const h1 =
    filter.kind === "niche" ? `${label} creators` : filter.kind === "city" ? `Creators in ${label}` : "Find creators for your brand";
  const description = clip(
    (filter.kind === "all"
      ? `Browse ${all.length} creators by niche, city and platform. `
      : `${facetCount} ${filter.kind === "niche" ? label.toLowerCase() + " creator" : "creator"}${facetCount === 1 ? "" : "s"}${filter.kind === "city" ? " in " + label : ""} on Brandzy. `) +
      "See their audience and starting rates, and send an inquiry straight to the creator. Free to contact, no sign-up.",
    158
  );
  // Filtered or searched views, and thin niche/city pages, stay out of search results.
  const indexable = !q && !platform && (filter.kind === "all" ? all.length > 0 : facetCount >= MIN_FOR_INDEX);
  const robots = indexable ? "index, follow, max-image-preview:large" : "noindex, follow";

  const ld = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": canonical,
    url: canonical,
    name: h1,
    description,
    isPartOf: { "@type": "WebSite", name: "Brandzy", url: SITE },
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: shown.length,
      itemListElement: shown.slice(0, 100).map((c, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: `${SITE}/${encodeURIComponent(c.username)}`,
        name: c.name,
      })),
    },
  };
  const crumbs = [
    { "@type": "ListItem", position: 1, name: "Brandzy", item: SITE + "/" },
    { "@type": "ListItem", position: 2, name: "Creators", item: SITE + "/creators" },
  ];
  if (filter.kind !== "all") crumbs.push({ "@type": "ListItem", position: 3, name: h1, item: canonical });

  const chip = (href, text, on) => `<a class="chip${on ? " on" : ""}" href="${esc(href)}">${esc(text)}</a>`;
  const platformsHere = Object.keys(PLATFORMS).filter((p) => all.some((c) => c.platforms.has(p)));

  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta name="robots" content="${robots}" />
<link rel="canonical" href="${esc(canonical)}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Brandzy" />
<meta property="og:title" content="${esc(h1)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:url" content="${esc(canonical)}" />
<meta property="og:image" content="${SITE}/og-image.png" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="icon" type="image/png" href="/assets/favicon.png" />
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/compare.css" />
<style>
  main { max-width: 1080px; }
  .search { display: flex; gap: 8px; margin: 18px 0 12px; }
  .search input { flex: 1; min-width: 0; border: 1px solid var(--border); border-radius: 999px; padding: 11px 18px; font: inherit; font-size: 15px; }
  .search input:focus { outline: 2px solid var(--brand); border-color: transparent; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
  .chips .lbl { font-size: 12px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; color: var(--text-faint); align-self: center; margin-right: 4px; }
  .chip { border: 1px solid var(--border); border-radius: 999px; padding: 6px 14px; font-size: 14px; font-weight: 600; color: var(--text); text-decoration: none; background: #fff; }
  .chip:hover { border-color: var(--brand); }
  .chip.on { background: var(--brand); border-color: var(--brand); color: #fff; }
  .count { color: var(--text-faint); font-size: 14px; margin: 14px 0 8px; }
  .grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; }
  .card { border: 1px solid var(--border); border-radius: 18px; padding: 16px; margin: 0; display: flex; flex-direction: column; gap: 10px; background: #fff; }
  .card .top { display: flex; gap: 12px; align-items: center; }
  .card .av { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; flex: none; background: var(--bg-soft); border: 1px solid var(--border); display: flex; align-items: center; justify-content: center; font-size: 22px; font-weight: 800; color: var(--brand-dark); }
  .card h2 { font-size: 17px; margin: 0; line-height: 1.3; }
  .card h2 a { color: var(--text); text-decoration: none; }
  .card .sub { font-size: 13px; color: var(--text-faint); }
  .card .tag { font-size: 14px; color: var(--text-dim); margin: 0; }
  .card .facts { display: flex; flex-wrap: wrap; gap: 6px; font-size: 13px; }
  .card .facts span { background: var(--bg-soft); border-radius: 999px; padding: 3px 10px; font-weight: 600; }
  .card .acts { display: flex; gap: 8px; margin-top: auto; }
  .card .acts .btn { flex: 1; padding: 9px 12px; font-size: 13px; }
  .empty { border: 1px dashed var(--border); border-radius: 18px; padding: 28px; text-align: center; color: var(--text-dim); }
  .how { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 8px 0; }
  .how div { border: 1px solid var(--border); border-radius: 16px; padding: 14px 16px; font-size: 15px; }
  .how strong { display: block; margin-bottom: 2px; }
</style>
<script type="application/ld+json">${jsonLd(ld)}</script>
<script type="application/ld+json">${jsonLd({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: crumbs })}</script>
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-5C2B6BQRZX"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-5C2B6BQRZX');
</script>
</head>
<body>
<header>
  <nav>
    <a class="logo" href="/"><img src="/assets/logo-mark.png" alt="" />Brandzy</a>
    <div class="nav-links">
      <a class="hide-sm" href="/creators">Find creators</a>
      <a class="hide-sm" href="/pricing">Pricing</a>
      <a class="btn" href="/get?utm_source=directory&amp;utm_medium=header" style="white-space:nowrap">Get listed</a>
    </div>
  </nav>
</header>
<main>
  <div class="crumbs"><a href="/">Brandzy</a> › <a href="/creators">Creators</a>${filter.kind !== "all" ? ` › ${esc(h1)}` : ""}</div>
  <h1>${esc(h1)}</h1>
  <p class="lede">Creators who run their page on Brandzy. See their audience and starting rates, then send an inquiry: it goes straight to the creator. Free to contact, no sign-up.</p>

  <form class="search" action="${esc(basePath)}" method="get" role="search">
    <input type="search" name="q" value="${esc(q)}" placeholder="Search by name, niche or city" aria-label="Search creators" />
    ${platform ? `<input type="hidden" name="platform" value="${esc(platform)}" />` : ""}
    <button class="btn" type="submit">Search</button>
  </form>

  ${niches.length ? `<div class="chips"><span class="lbl">Niche</span>${chip("/creators", "All", filter.kind === "all")}${niches.slice(0, 16).map((n) => chip(`/creators/${n.slug}`, n.label, filter.kind === "niche" && filter.slug === n.slug)).join("")}</div>` : ""}
  ${cities.length ? `<div class="chips"><span class="lbl">City</span>${cities.slice(0, 16).map((n) => chip(`/creators/city/${n.slug}`, n.label, filter.kind === "city" && filter.slug === n.slug)).join("")}</div>` : ""}
  ${platformsHere.length > 1 ? `<div class="chips"><span class="lbl">Platform</span>${chip(basePath + (q ? "?q=" + encodeURIComponent(q) : ""), "Any", !platform)}${platformsHere.map((p) => chip(`${basePath}?platform=${p}${q ? "&q=" + encodeURIComponent(q) : ""}`, PLATFORMS[p], platform === p)).join("")}</div>` : ""}

  <p class="count">${shown.length} creator${shown.length === 1 ? "" : "s"}${q ? ` matching “${esc(q)}”` : ""}</p>
  ${shown.length
    ? `<ul class="grid">
    ${shown.map(card).join("\n    ")}
  </ul>`
    : `<div class="empty">No creators match yet. <a href="/creators">See everyone</a>.</div>`}

  <h2 style="margin-top:40px">How it works for brands</h2>
  <div class="how">
    <div><strong>1. Pick a creator</strong>Filter by niche, city or platform and open their page for products, past brands and rates.</div>
    <div><strong>2. Send an inquiry</strong>Your brand name, budget and brief go straight to the creator's Brandzy inbox.</div>
    <div><strong>3. Agree the details</strong>The creator gets back to you at the email you leave. You agree the deal and pay them directly.</div>
  </div>

  <section class="cta">
    <h2>Are you a creator? Get listed</h2>
    <p>Make your free Brandzy page with your media kit and rate card, keep "Work with me" on, and brands can find you here.</p>
    <a class="btn" href="/get?utm_source=directory&amp;utm_medium=cta">Get the Brandzy app</a>
  </section>
</main>
<footer>
  <div class="footer-wrap">
    <span>© Brandzy</span>
    <a href="/">Home</a>
    <a href="/creators">Find creators</a>
    <a href="/pricing">Pricing</a>
    <a href="/influencer-media-kit">Media kit</a>
    <a href="/privacy">Privacy</a>
    <a href="/terms">Terms</a>
  </div>
</footer>
</body>
</html>`;
}

function card(c) {
  const page = `/${encodeURIComponent(c.username)}?src=directory`;
  const inquire = `/app/?src=directory#/${encodeURIComponent(c.username)}/work`;
  const sub = [c.niche, c.location].filter(Boolean).join(" · ");
  const top = c.stats[0];
  const facts = [];
  if (top) facts.push(`${followers(top.follower_count)} ${PLATFORMS[platformKey(top.platform)] || top.platform}`);
  if (c.stats.length > 1) facts.push(`${followers(c.total)} total`);
  if (c.fromRate) facts.push(`From ${money(c.fromRate, c.currency)}`);
  return `<li class="card">
      <div class="top">
        ${c.avatar
          ? `<img class="av" src="${esc(c.avatar)}" alt="" width="56" height="56" loading="lazy" />`
          : `<div class="av" aria-hidden="true">${esc(c.name.charAt(0).toUpperCase())}</div>`}
        <div><h2><a href="${esc(page)}">${esc(c.name)}</a></h2><div class="sub">@${esc(c.username)}${sub ? " · " + esc(sub) : ""}</div></div>
      </div>
      ${c.tagline ? `<p class="tag">${esc(clip(c.tagline, 110))}</p>` : ""}
      ${facts.length ? `<div class="facts">${facts.map((f) => `<span>${esc(f)}</span>`).join("")}</div>` : ""}
      <div class="acts"><a class="btn btn-ghost" href="${esc(page)}">View profile</a><a class="btn" href="${esc(inquire)}" rel="nofollow">Send inquiry</a></div>
    </li>`;
}

function clip(s, n) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
}
