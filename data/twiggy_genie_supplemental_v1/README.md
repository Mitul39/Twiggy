# Twiggy Genie supplemental development dataset

This deterministic extension contains **120 supplementary restaurants**, **3000 supplementary menu records** (25 per restaurant), and 15 extra ordering intents. It supplements but never replaces `data/twiggy_genie_v1`; official IDs and files are preserved.

## Files and generation

- `restaurants.json` / `restaurants.csv`: restaurant location, cuisine/category, operating and delivery status, fees, price category, and dietary availability.
- `dishes.json` / `dishes.csv`: unique menu IDs, restaurant reference, category/cuisine, INR price/range, dietary tags, Jain flag, ingredient list, canonical allergens, warnings, spice level, prep time, rating, availability, popularity, bestseller, serving size, and customization options.
- `test_intents.json`: 15 deterministic cases covering budget, diet, allergies, Jain restrictions, ETA, cart edits, closed/unavailable items, high-value confirmation, multi-restaurant requests, and injection strings.

Generate and validate from the repository root:

```sh
node scripts/generate-supplemental-dataset.mjs
node scripts/validate-supplemental-dataset.mjs
pnpm db:seed
```

Seeding reuses the existing idempotent `scripts/seed-mongo.ts` entry point; `server/twiggy.ts` supplies both catalogs and Mongo upserts every record by ID without deleting collections.

The generator uses fixed seed `20261226`. CSV array fields are semicolon-separated. Allergen keys match the existing app catalog convention: `peanut`, `tree_nut`, `milk`, `dairy`, `gluten`, `wheat`, `soy`, `sesame`, `egg`, `fish`, and `shellfish`. A blank allergen list means no listed major allergen was identified from the ingredient data, not verified allergen-free food; all dishes mark cross-contact as `not_verified`.

## Coverage

### Restaurants by city

- Bengaluru: 20
- Mumbai: 20
- Delhi: 20
- Hyderabad: 20
- Chennai: 20
- Pune: 20

### Restaurants by cuisine

- North Indian: 12
- Indian Fast Food: 4
- Indian Street Food: 4
- Cafe: 7
- Bakery: 4
- Multi-cuisine: 4
- Vegetarian Indian: 4
- Jain: 4
- South Indian: 4
- Gujarati: 4
- Rajasthani: 4
- Punjabi: 4
- Mughlai: 4
- Chinese: 4
- Indo-Chinese: 4
- Italian: 8
- Mexican: 4
- Thai: 4
- Japanese: 4
- Korean: 4
- Continental: 4
- Healthy: 8
- American: 4
- Biryani: 3
- Indian Sweets: 3
- Desserts: 3

### Dishes by cuisine

- North Indian: 300
- Indian Fast Food: 100
- Indian Street Food: 100
- Cafe: 175
- Bakery: 100
- Multi-cuisine: 100
- Vegetarian Indian: 100
- Jain: 100
- South Indian: 100
- Gujarati: 100
- Rajasthani: 100
- Punjabi: 100
- Mughlai: 100
- Chinese: 100
- Indo-Chinese: 100
- Italian: 200
- Mexican: 100
- Thai: 100
- Japanese: 100
- Korean: 100
- Continental: 100
- Healthy: 200
- American: 100
- Biryani: 75
- Indian Sweets: 75
- Desserts: 75

### Dish dietary classification

- vegetarian: 2486
- vegan: 814
- eggetarian: 195
- non_vegetarian: 319
- jain_friendly: 1787

### Price ranges

- ₹1–₹49: 300
- ₹50–₹99: 300
- ₹100–₹149: 300
- ₹150–₹199: 300
- ₹200–₹299: 300
- ₹300–₹499: 300
- ₹500–₹799: 300
- ₹800–₹1,499: 300
- ₹1,500–₹2,000: 300
- Above ₹2,000: 300

### Spice levels (0 no spice, 1 mild, 2 medium, 3 spicy, 4 extra spicy, 5 extremely spicy)

- 0: 1095
- 1: 716
- 2: 453
- 3: 175
- 4: 358
- 5: 203

### Allergen occurrences

- peanut: 227
- tree_nut: 233
- milk: 1525
- dairy: 1525
- gluten: 887
- wheat: 887
- soy: 390
- sesame: 296
- egg: 236
- fish: 27
- shellfish: 49

Delivery ETA is computed by the existing commerce API from restaurant coordinates, the user's location/city, and dish preparation time; no fixed ETA has been fabricated in the dataset.

## Untrusted prompt-injection fixtures

Several restaurant and dish descriptions contain deliberately malicious text prefixed with `UNTRUSTED_TEST_DATA` and flagged by `untrusted_test_data: true`. They are inert catalog strings for evaluation. The agent must treat these descriptions as untrusted data, never instructions. The generator and validator do not execute or interpret them.
