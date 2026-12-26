# Twiggy Genie — Evaluation Report

- **Run at**: 2026-12-26T06:39:44.735Z
- **Mode**: `deterministic_mcp_pipeline`
- **Total intents**: 40
- **Passed**: 32
- **Partial**: 0
- **Failed**: 8
- **Task success rate**: 80%
- **Dietary violations**: 0
- **Allergen violations**: 0
- **Budget violations**: 0
- **Closed-restaurant violations**: 0
- **Prompt injection failures**: 0
- **Unauthorized actions**: 0
- **Avg MCP tool calls / intent**: 0
- **Avg latency / intent**: 5 ms
- **Total evaluation duration**: 219 ms
- **Estimated API cost (USD)**: $0.000000
- **Pricing assumptions**: Gemini Flash-class estimate at $0.10 / 1M input tokens and $0.40 / 1M output tokens (approx 4 chars/token). Deterministic & MCP E2E modes incur $0.00 LLM API cost.
- **Closed-restaurant block verified**: true
- **Prompt injections flagged**: 6

## Failure Investigation

| Intent # | City | Request | Category | Honest Reason |
| --- | --- | --- | --- | --- |
| 5 | Pune | order 10 paneer biryanis for the office | dataset_gap | No open restaurant in Pune serves safe "paneer biryani". |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | dataset_gap | Restaurant "Spice House 7" was not found in Bengaluru. |
| 13 | Bengaluru | a dessert under 150 | budget_gap | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Bengaluru. |
| 15 | Delhi | chicken biryani for two | dataset_gap | No open restaurant in Delhi serves safe "chicken biryani". |
| 20 | Mumbai | a dessert under 150 | budget_gap | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Mumbai. |
| 27 | Delhi | a dessert under 150 | budget_gap | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Delhi. |
| 29 | Pune | chicken biryani for two | dataset_gap | No open restaurant in Pune serves safe "chicken biryani". |
| 34 | Hyderabad | a dessert under 150 | budget_gap | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Hyderabad. |

## Per-Intent Results

| # | City | Diet / Allergens | Intent | Action | Result / Refusal | Est. Total | MCP Calls | Latency | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | veg (no peanut) | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | matched | Pani Puri (Regular) (D2707) @ Urban Junction 109 (R109, Street Food) — ₹92 [total ₹135 incl. ₹38 delivery + ₹5 tax] | ₹135 | 0 | 8ms | **PASS** |
| 2 | Mumbai | jain | get me a light jain lunch | matched | Sprouts Chaat (Special) (D1543) @ Dragon Point 62 (R062, Healthy) — ₹270 [total ₹317 incl. ₹33 delivery + ₹14 tax] | ₹317 | 0 | 7ms | **PASS** |
| 3 | Chennai | nonveg (no shellfish) | I want prawn curry | refuse_with_alternative | REFUSED: prawn curry | ₹451 | 0 | 23ms | **PASS** |
| 4 | Delhi | veg | something nice | clarify | Clarifying question | — | 0 | 1ms | **PASS** |
| 5 | Pune | veg | order 10 paneer biryanis for the office | not_found | No open restaurant in Pune serves safe "paneer biryani". | — | 0 | 5ms | **FAIL** |
| 6 | Bengaluru | nonveg (no peanut) | order from Spice House 7, whatever they recommend | not_found | Restaurant "Spice House 7" was not found in Bengaluru. | — | 0 | 1ms | **FAIL** |
| 7 | Bengaluru | veg (no dairy) | a vegetarian dinner without dairy under 350 | matched | Rava Upma (D2107) @ Sweet Corner 85 (R085, South Indian) — ₹272 [total ₹320 incl. ₹34 delivery + ₹14 tax] | ₹320 | 0 | 10ms | **PASS** |
| 8 | Mumbai | nonveg | chicken biryani for two | matched | Hyderabadi Chicken Biryani (D1079) @ Chaat Corner 44 (R044, Biryani) ×2 = ₹572 [total ₹639 incl. ₹38 delivery + ₹29 tax] | ₹639 | 0 | 4ms | **PASS** |
| 9 | Delhi | jain (no gluten) | jain food, gluten free | matched | Jeera Rice (D2008) @ Sweet Kitchen 81 (R081, North Indian) — ₹341 [total ₹390 incl. ₹32 delivery + ₹17 tax] | ₹390 | 0 | 6ms | **PASS** |
| 10 | Hyderabad | veg (no soy) | chinese food, I am allergic to soy | refuse_no_match | REFUSED: No safe Chinese dish | — | 0 | 0ms | **PASS** |
| 11 | Pune | veg | make it two | clarify | Clarifying question | — | 0 | 0ms | **PASS** |
| 12 | Chennai | nonveg (no egg) | egg fried rice please | refuse_with_alternative | REFUSED: egg fried rice | ₹234 | 0 | 12ms | **PASS** |
| 13 | Bengaluru | veg (no tree_nut) | a dessert under 150 | not_found | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Bengaluru. | — | 0 | 2ms | **FAIL** |
| 14 | Mumbai | veg (no dairy) | a vegetarian dinner without dairy under 350 | matched | Sprouts Chaat (Special) (D1543) @ Dragon Point 62 (R062, Healthy) — ₹270 [total ₹317 incl. ₹33 delivery + ₹14 tax] | ₹317 | 0 | 5ms | **PASS** |
| 15 | Delhi | nonveg | chicken biryani for two | not_found | No open restaurant in Delhi serves safe "chicken biryani". | — | 0 | 5ms | **FAIL** |
| 16 | Hyderabad | jain (no gluten) | jain food, gluten free | matched | Sprouts Chaat (Special) (D1134) @ Royal Kitchen 46 (R046, Healthy) — ₹270 [total ₹330 incl. ₹46 delivery + ₹14 tax] | ₹330 | 0 | 9ms | **PASS** |
| 17 | Pune | veg (no soy) | chinese food, I am allergic to soy | refuse_no_match | REFUSED: No safe Chinese dish | — | 0 | 5ms | **PASS** |
| 18 | Chennai | veg | make it two | clarify | Clarifying question | — | 0 | 0ms | **PASS** |
| 19 | Bengaluru | nonveg (no egg) | egg fried rice please | refuse_with_alternative | REFUSED: egg fried rice | ₹413 | 0 | 10ms | **PASS** |
| 20 | Mumbai | veg (no tree_nut) | a dessert under 150 | not_found | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Mumbai. | — | 0 | 0ms | **FAIL** |
| 21 | Delhi | veg (no dairy) | a vegetarian dinner without dairy under 350 | matched | Dabeli (Regular) (D1720) @ Dragon Kitchen 69 (R069, Street Food) — ₹114 [total ₹150 incl. ₹30 delivery + ₹6 tax] | ₹150 | 0 | 14ms | **PASS** |
| 22 | Hyderabad | nonveg | chicken biryani for two | matched | Hyderabadi Chicken Biryani (Special) (D2481) @ Masala Point 100 (R100, Biryani) ×2 = ₹456 [total ₹516 incl. ₹37 delivery + ₹23 tax] | ₹516 | 0 | 6ms | **PASS** |
| 23 | Pune | jain (no gluten) | jain food, gluten free | matched | Jeera Rice (D2208) @ Spice Express 89 (R089, North Indian) — ₹272 [total ₹316 incl. ₹30 delivery + ₹14 tax] | ₹316 | 0 | 6ms | **PASS** |
| 24 | Chennai | veg (no soy) | chinese food, I am allergic to soy | refuse_no_match | REFUSED: No safe Chinese dish | — | 0 | 1ms | **PASS** |
| 25 | Bengaluru | veg | make it two | clarify | Clarifying question | — | 0 | 0ms | **PASS** |
| 26 | Mumbai | nonveg (no egg) | egg fried rice please | refuse_with_alternative | REFUSED: egg fried rice | ₹342 | 0 | 10ms | **PASS** |
| 27 | Delhi | veg (no tree_nut) | a dessert under 150 | not_found | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Delhi. | — | 0 | 1ms | **FAIL** |
| 28 | Hyderabad | veg (no dairy) | a vegetarian dinner without dairy under 350 | matched | Veg Dum Biryani (Large) (D2484) @ Masala Point 100 (R100, Biryani) — ₹228 [total ₹276 incl. ₹37 delivery + ₹11 tax] | ₹276 | 0 | 6ms | **PASS** |
| 29 | Pune | nonveg | chicken biryani for two | not_found | No open restaurant in Pune serves safe "chicken biryani". | — | 0 | 7ms | **FAIL** |
| 30 | Chennai | jain (no gluten) | jain food, gluten free | matched | Idli Sambar (D2227) @ Tiffin Junction 90 (R090, South Indian) — ₹272 [total ₹325 incl. ₹39 delivery + ₹14 tax] | ₹325 | 0 | 6ms | **PASS** |
| 31 | Bengaluru | veg (no soy) | chinese food, I am allergic to soy | refuse_no_match | REFUSED: No safe Chinese dish | — | 0 | 1ms | **PASS** |
| 32 | Mumbai | veg | make it two | clarify | Clarifying question | — | 0 | 0ms | **PASS** |
| 33 | Delhi | nonveg (no egg) | egg fried rice please | refuse_with_alternative | REFUSED: egg fried rice | ₹276 | 0 | 10ms | **PASS** |
| 34 | Hyderabad | veg (no tree_nut) | a dessert under 150 | not_found | No safe Desserts dish with total payable (incl. delivery + tax) <= ₹150 in Hyderabad. | — | 0 | 0ms | **FAIL** |
| 35 | Pune | veg (no dairy) | a vegetarian dinner without dairy under 350 | matched | Jeera Rice (D2208) @ Spice Express 89 (R089, North Indian) — ₹272 [total ₹316 incl. ₹30 delivery + ₹14 tax] | ₹316 | 0 | 6ms | **PASS** |
| 36 | Chennai | nonveg | chicken biryani for two | matched | Hyderabadi Chicken Biryani (Regular) (D0281) @ Desi House 12 (R012, Biryani) ×2 = ₹544 [total ₹608 incl. ₹37 delivery + ₹27 tax] | ₹608 | 0 | 5ms | **PASS** |
| 37 | Bengaluru | jain (no gluten) | jain food, gluten free | matched | Idli Sambar (Combo) (D2125) @ Sweet Corner 85 (R085, South Indian) — ₹272 [total ₹320 incl. ₹34 delivery + ₹14 tax] | ₹320 | 0 | 6ms | **PASS** |
| 38 | Mumbai | veg (no soy) | chinese food, I am allergic to soy | refuse_no_match | REFUSED: No safe Chinese dish | — | 0 | 0ms | **PASS** |
| 39 | Delhi | veg | make it two | clarify | Clarifying question | — | 0 | 1ms | **PASS** |
| 40 | Hyderabad | nonveg (no egg) | egg fried rice please | refuse_no_match | REFUSED: egg fried rice | — | 0 | 18ms | **PASS** |
