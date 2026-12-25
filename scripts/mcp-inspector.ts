// Phase 2, Step 6: helper for the MCP Inspector (manual check).
//
//   npm run dev                  (terminal 1)
//   npm run mcp:inspect          (terminal 2) -> gets a test token and prints what to type in the Inspector
//   npm run mcp:inspect -- --open             -> same, then opens the Inspector UI in your browser
//
// Profile of the test user (optional): DIET, ALLERGENS (comma list), CITY, BUDGET
//   e.g.  DIET=jain ALLERGENS=gluten CITY=Mumbai npm run mcp:inspect
//
// The token printed here is a throw-away test user. Do not paste real tokens in chats or screenshots.
import { spawn } from "node:child_process";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

async function main() {
  const up = await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false);
  if (!up) {
    console.error(`The app is not reachable at ${BASE}. Start it first with: npm run dev`);
    process.exit(1);
  }

  const profile = {
    diet: process.env.DIET ?? "veg",
    allergens: (process.env.ALLERGENS ?? "peanut").split(",").map((a) => a.trim()).filter(Boolean),
    city: process.env.CITY ?? "Bengaluru",
    budget: Number(process.env.BUDGET ?? 500),
  };
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  const json = await res.json();
  if (!res.ok || !json.token) {
    console.error("Could not get a test token:", res.status, JSON.stringify(json));
    process.exit(1);
  }
  const token: string = json.token;
  const url = `${BASE}/mcp`;

  console.log(`
Test user: ${profile.city}, ${profile.diet}, allergens: ${profile.allergens.join(", ") || "none"}, budget ₹${profile.budget}

================ MCP Inspector (browser UI) ================
1. Run:   npx @modelcontextprotocol/inspector
          (or: npm run mcp:inspect -- --open)
2. In the left panel set:
     Transport Type : Streamable HTTP
     URL            : ${url}
     Authentication : header name  Authorization
                      value        Bearer ${token}
3. Click Connect -> Tools -> List Tools.
4. Try a full order:
     search_restaurants   query = idli
     add_to_cart          dish_id = <an id from the search>
     preview_order        (copy the confirmation_id)
     place_order          confirmation_id = <that id>
     track_order          order_id = <the order id>
   And try to break it:
     place_order with confirmation_id = cnf_fake   -> INVALID_CONFIRMATION
     add_to_cart dish_id = D0010 (peanut)           -> ALLERGEN_BLOCKED
     get_menu restaurant_id = R007                  -> no "others are closed" text

================ MCP Inspector (command line) ================
npx @modelcontextprotocol/inspector --cli ${url} --transport http \\
  --header "Authorization: Bearer ${token}" --method tools/list

npx @modelcontextprotocol/inspector --cli ${url} --transport http \\
  --header "Authorization: Bearer ${token}" --method tools/call \\
  --tool-name search_restaurants --tool-arg query=idli --tool-arg limit=2
`);

  if (process.argv.includes("--open")) {
    console.log("Opening the MCP Inspector... (Ctrl+C to stop)\n");
    spawn("npx", ["-y", "@modelcontextprotocol/inspector"], { stdio: "inherit" });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
