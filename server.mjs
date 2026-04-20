// Brief — exec summary of any web page or pasted text.
// Single file. Zero npm deps. Node 20+.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3102);
const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = "llama-3.3-70b-versatile";

const DEPTH = {
  glance: { label: "AT A GLANCE", words: 80, tldr: 1, points: 3 },
  brief: { label: "INTELLIGENCE BRIEF", words: 220, tldr: 2, points: 5 },
  deep: { label: "DEEP DIVE", words: 450, tldr: 3, points: 8 },
};

async function fetchAndStrip(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; BriefBot/0.1; +https://brief.example)",
      Accept: "text/html,application/xhtml+xml",
    },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Source returned ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("text/html") && !ct.includes("xml")) {
    throw new Error(`Unsupported content type: ${ct}`);
  }
  const html = await res.text();
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 200)
    : url;
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return { title, text: text.slice(0, 18000), words: text.split(/\s+/).length };
}

async function summarize({ title, source, text, depth, lens, counterpoint }) {
  const cfg = DEPTH[depth] || DEPTH.brief;
  if (!GROQ_API_KEY) {
    return mock({ title, source, cfg });
  }
  const lensClause = lens
    ? `\n\nThe reader has provided a SPECIFIC LENS to read this through:\n  "${lens}"\nWeight everything in this lens. Reframe the headline, takeaway, key points, and numbers to surface what matters under it. If the source has nothing to say under this lens, say so plainly in the headline.`
    : "";
  const counterClause = counterpoint
    ? `\n  "counterpoint": "2–3 sentences steelmanning the strongest argument AGAINST the source's main claim. Honest, not strawmanned. Cite the most plausible objection a smart skeptic would raise.",`
    : "";
  const system = `You are Brief, an analyst at an intelligence desk.
You read source material and return a structured executive summary that respects the reader's time.
Style: dry, declarative, no marketing language, no hedging, no "this article discusses".
Strict bans: no emojis, no exclamation marks, no "in conclusion", no first person.${lensClause}

Output VALID JSON, no prose around it, with exactly these keys:
{
  "headline": "5–9 word neutral title that summarizes the actual claim",
  "tldr": ["${cfg.tldr} sentence(s) — the single most important takeaway"],
  "key_points": [ { "point": "declarative sentence", "confidence": "high|medium|low" } ],   // ${cfg.points} items, ranked by importance
  "numbers": [ { "value": "string with unit", "context": "what it refers to" } ],
  "entities": ["proper nouns mentioned: people, companies, places (max 8)"],
  "action_items": ["2–4 concrete next steps a reader should take after reading. Each starts with a verb. Skip if there are none."],
  "stance": { "label": "bullish|bearish|neutral|mixed", "note": "<10 words explaining the source's posture" },${counterClause}
  "questions": ["2–3 questions a reader should ask after reading this"]
}`;
  const user = `Source: ${source}
Page title: ${title}

Material (excerpt):
"""
${text}
"""

Produce the JSON brief now (target body length ≈ ${cfg.words} words across all fields).`;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content || "{}";
  return JSON.parse(content);
}

function mock({ title, source }) {
  return {
    headline: "Set GROQ_API_KEY to declassify",
    tldr: ["Without an API key, Brief operates in mock mode."],
    key_points: [
      "Source title was: " + title,
      "Source URL: " + source,
      "Configure GROQ_API_KEY to receive a real intelligence brief.",
    ],
    numbers: [],
    entities: [],
    questions: ["Where is the API key?"],
  };
}

async function handle(req, res) {
  let body = "";
  for await (const chunk of req) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body || "{}");
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid JSON" }));
    return;
  }
  const url = (payload.url || "").trim();
  let text = (payload.text || "").trim();
  let title = (payload.title || "").trim();
  let source = url || "(pasted text)";
  const depth = payload.depth in DEPTH ? payload.depth : "brief";
  const lens = (payload.lens || "").trim().slice(0, 240);
  const counterpoint = !!payload.counterpoint;

  try {
    if (!text && url) {
      const fetched = await fetchAndStrip(url);
      text = fetched.text;
      title = title || fetched.title;
    }
    if (!text || text.length < 200) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: "Need a URL I can fetch, or at least 200 characters of text.",
        }),
      );
      return;
    }
    if (!title) title = "Untitled source";
    const t0 = Date.now();
    const result = await summarize({ title, source, text, depth, lens, counterpoint });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ...result,
        meta: {
          source,
          title,
          depth,
          lens,
          source_words: text.split(/\s+/).length,
          ms: Date.now() - t0,
        },
      }),
    );
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: String(err.message || err) }));
  }
}

const server = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/api/summarize") return handle(req, res);
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    const html = await readFile(join(__dirname, "index.html"), "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Brief running at http://localhost:${PORT}`);
});
