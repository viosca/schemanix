#!/usr/bin/env node
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const offline = process.argv.includes("--offline");
const estTokens = (bytes) => Math.ceil(bytes / 4);
const pctDelta = (base, val) => {
  if (!base || base <= 0) return "0.0%";
  const pct = ((val - base) / base) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
};

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["packages/mcp/dist/bin.js", "--site", "wikipedia"]
});

const client = new Client({ name: "schemanix-token-benchmark", version: "0.6.5" });

try {
  await client.connect(transport);

  const exec = async (command, extra = {}) => {
    const res = await client.callTool({
      name: "snx_exec",
      arguments: { command, ...extra }
    });
    return res.content.map((c) => ("text" in c && typeof c.text === "string" ? c.text : "")).join("");
  };

  // 1. MCP Schema & Orientation Footprint
  const instructions = client.getInstructions() || "";
  const toolsRes = await client.listTools();
  const toolsJson = JSON.stringify(toolsRes.tools);

  const instrBytes = Buffer.byteLength(instructions, "utf8");
  const toolsBytes = Buffer.byteLength(toolsJson, "utf8");
  const totalSchemaBytes = instrBytes + toolsBytes;

  console.log("### 1. MCP Schema & Orientation Overhead\n");
  console.log("| Metric | Bytes (UTF-8) | Est. Tokens (`bytes/4`) |");
  console.log("| --- | ---: | ---: |");
  console.log(`| Exposed tools (\`tools/list\`) | ${toolsBytes.toLocaleString("en-US")} B (${toolsRes.tools.length} tools) | ~${estTokens(toolsBytes).toLocaleString("en-US")} |`);
  console.log(`| Session instructions (\`InitializeResult\`) | ${instrBytes.toLocaleString("en-US")} B | ~${estTokens(instrBytes).toLocaleString("en-US")} |`);
  console.log(`| **Total per-turn Schemanix overhead** | **${totalSchemaBytes.toLocaleString("en-US")} B** | **~${estTokens(totalSchemaBytes).toLocaleString("en-US")}** |`);

  // 2. Deterministic 25-Entity Collection Serialization
  const sampleCards = Array.from({ length: 25 }, (_, i) => ({
    id: `sc_${1000 + i}`,
    title: `Faction Guard #${i + 1}`,
    type: i % 3 === 0 ? "character" : i % 3 === 1 ? "location" : "faction",
    keys: `guard_${i + 1}, watch, district_${(i % 5) + 1}`,
    isPinned: i < 3,
    updatedAt: "2026-12-01T12:00:00Z"
  }));
  const jsonPretty = JSON.stringify(sampleCards, null, 2);
  await exec("cat > /local/cards.json", { stdin: jsonPretty });
  const yamlOut = await exec("cat -y /local/cards.json");
  const toonOut = await exec("cat -t /local/cards.json");

  const jsonBytes = Buffer.byteLength(jsonPretty, "utf8");
  const yamlBytes = Buffer.byteLength(yamlOut, "utf8");
  const toonBytes = Buffer.byteLength(toonOut, "utf8");

  console.log("\n### 2. 25-Entity Collection Serialization (`/local/cards.json`)\n");
  console.log("| Representation | Bytes (UTF-8) | Est. Tokens | vs. Pretty JSON |");
  console.log("| --- | ---: | ---: | ---: |");
  console.log(`| Pretty JSON baseline | ${jsonBytes.toLocaleString("en-US")} B | ~${estTokens(jsonBytes).toLocaleString("en-US")} | baseline |`);
  console.log(`| YAML (\`cat -y\`) | ${yamlBytes.toLocaleString("en-US")} B | ~${estTokens(yamlBytes).toLocaleString("en-US")} | ${pctDelta(jsonBytes, yamlBytes)} |`);
  console.log(`| TOON (\`cat -t\`) | ${toonBytes.toLocaleString("en-US")} B | ~${estTokens(toonBytes).toLocaleString("en-US")} | ${pctDelta(jsonBytes, toonBytes)} |`);

  if (!offline) {
    // 3. Live Wikipedia Lazy VFS & Server-Side Piping
    const wcWiki = await exec("wc -c '/pages/Alan Turing/source'");
    const fullWikiBytes = parseInt(wcWiki.trim(), 10);
    const wikiRows = [
      { label: "Summary (`cat '/pages/Alan Turing/summary'`)", text: await exec("cat '/pages/Alan Turing/summary'") },
      { label: "Section index (`ls -1N '/pages/Alan Turing/sections'`)", text: await exec("ls -1N '/pages/Alan Turing/sections'") },
      { label: "Single section (`01 Early life and education`)", text: await exec("cat '/pages/Alan Turing/sections/01 Early life and education'") },
      { label: "Piped filter (`... | grep -i Sherborne`)", text: await exec("cat '/pages/Alan Turing/sections/01 Early life and education' | grep -i Sherborne") }
    ];

    console.log("\n### 3. Live Wikipedia Lazy VFS (`/pages/Alan Turing`)\n");
    console.log("| Operation | Payload Bytes | Est. Tokens | vs. Full Source |");
    console.log("| --- | ---: | ---: | ---: |");
    console.log(`| Full page wikitext (\`wc -c '/pages/Alan Turing/source'\`) | ${fullWikiBytes.toLocaleString("en-US")} B | ~${estTokens(fullWikiBytes).toLocaleString("en-US")} | baseline |`);
    for (const row of wikiRows) {
      const b = Buffer.byteLength(row.text, "utf8");
      console.log(`| ${row.label} | ${b.toLocaleString("en-US")} B | ~${estTokens(b).toLocaleString("en-US")} | ${pctDelta(fullWikiBytes, b)} |`);
    }

    // 4. Live Wikidata j:* Traversal & TOON
    const wcWd = await exec("wc -c /wikidata/Q7251", { site: "wikidata" });
    const fullWdBytes = parseInt(wcWd.trim(), 10);
    const wdRows = [
      { label: "Scalar leaf (`cat /wikidata/Q7251/descriptions/en`)", text: await exec("cat /wikidata/Q7251/descriptions/en", { site: "wikidata" }) },
      { label: "Subtree JSON (`cat /wikidata/Q7251/claims/P69`)", text: await exec("cat /wikidata/Q7251/claims/P69", { site: "wikidata" }) },
      { label: "Subtree TOON (`cat -t /wikidata/Q7251/claims/P69`)", text: await exec("cat -t /wikidata/Q7251/claims/P69", { site: "wikidata" }) }
    ];

    console.log("\n### 4. Live Wikidata `j:ro` Subtree Traversal & TOON (`/wikidata/Q7251`)\n");
    console.log("| Operation | Payload Bytes | Est. Tokens | vs. Full Q7251 |");
    console.log("| --- | ---: | ---: | ---: |");
    console.log(`| Full entity JSON (\`wc -c /wikidata/Q7251\`) | ${fullWdBytes.toLocaleString("en-US")} B | ~${estTokens(fullWdBytes).toLocaleString("en-US")} | baseline |`);
    for (const row of wdRows) {
      const b = Buffer.byteLength(row.text, "utf8");
      console.log(`| ${row.label} | ${b.toLocaleString("en-US")} B | ~${estTokens(b).toLocaleString("en-US")} | ${pctDelta(fullWdBytes, b)} |`);
    }
  } else {
    console.log("\n*(Skipped live Wikipedia/Wikidata benchmarks due to `--offline` flag.)*");
  }
} finally {
  await client.close();
}
