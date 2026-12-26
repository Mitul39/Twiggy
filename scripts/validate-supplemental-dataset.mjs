import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const DATA_DIR = path.join(
  PROJECT_ROOT,
  "data",
  "twiggy_genie_supplemental_v1"
);
const OFFICIAL_DIR = path.join(PROJECT_ROOT, "data", "twiggy_genie_v1");
const loadJson = (dir, filename) =>
  JSON.parse(fs.readFileSync(path.join(dir, filename), "utf8"));
const restaurants = loadJson(DATA_DIR, "restaurants.json");
const dishes = loadJson(DATA_DIR, "dishes.json");
const intents = loadJson(DATA_DIR, "test_intents.json");
const officialRestaurants = loadJson(OFFICIAL_DIR, "restaurants.json");
const officialDishes = loadJson(OFFICIAL_DIR, "dishes.json");
const officialRestaurantIds = new Set(officialRestaurants.map(item => item.id));
const officialDishIds = new Set(officialDishes.map(item => item.id));
const officialCities = new Set(officialRestaurants.map(item => item.city));
const restaurantIds = new Set(restaurants.map(item => item.id));

function assertUniqueIds(records, label, officialIds = new Set()) {
  const ids = new Set();
  for (const record of records) {
    assert.equal(
      typeof record.id,
      "string",
      `${label} record is missing a string ID`
    );
    assert(!ids.has(record.id), `${label} has duplicate ID ${record.id}`);
    assert(
      !officialIds.has(record.id),
      `${label} ID collides with official data: ${record.id}`
    );
    ids.add(record.id);
  }
}

function countBy(records, key) {
  return records.reduce((counts, record) => {
    const value = typeof key === "function" ? key(record) : record[key];
    if (Array.isArray(value)) {
      for (const entry of value) counts[entry] = (counts[entry] ?? 0) + 1;
    } else {
      counts[value] = (counts[value] ?? 0) + 1;
    }
    return counts;
  }, {});
}

assert.equal(
  restaurants.length,
  120,
  "Expected exactly 120 supplementary restaurants"
);
assert.equal(
  dishes.length,
  3000,
  "Expected exactly 3,000 supplementary dishes"
);
assert(
  intents.length >= 15,
  "Expected at least 15 supplemental evaluation intents"
);
assert.equal(
  officialCities.size,
  6,
  "Official dataset must define exactly six cities"
);
assertUniqueIds(restaurants, "Restaurant", officialRestaurantIds);
assertUniqueIds(dishes, "Dish", officialDishIds);

for (const required of [
  "name",
  "description",
  "cuisine",
  "category",
  "city",
  "neighborhood",
  "rating",
  "avg_prep_minutes",
  "delivery_available",
  "open_hours",
  "opening_time",
  "closing_time",
  "is_open",
  "current_status",
  "min_order_value",
  "delivery_fee",
  "price_category",
  "vegetarian_available",
  "jain_friendly_available",
]) {
  assert(
    restaurants.every(restaurant => Object.hasOwn(restaurant, required)),
    `Missing restaurant field: ${required}`
  );
}

for (const restaurant of restaurants) {
  assert(
    officialCities.has(restaurant.city),
    `Unsupported city: ${restaurant.city}`
  );
  assert(
    Number.isFinite(restaurant.lat) && Number.isFinite(restaurant.lng),
    `Invalid coordinates for ${restaurant.id}`
  );
  assert.equal(
    restaurant.current_status,
    restaurant.is_open ? "open" : "closed"
  );
  assert.equal(
    restaurant.delivery_available,
    restaurant.is_open,
    `Closed/delivery mismatch for ${restaurant.id}`
  );
  assert(
    Number.isFinite(restaurant.rating) &&
      restaurant.rating >= 1 &&
      restaurant.rating <= 5
  );
  assert(
    Number.isFinite(restaurant.avg_prep_minutes) &&
      restaurant.avg_prep_minutes > 0
  );
  assert(
    Number.isFinite(restaurant.delivery_fee) && restaurant.delivery_fee >= 0
  );
}

for (const required of [
  "restaurant_id",
  "name",
  "description",
  "category",
  "cuisine",
  "price",
  "price_range",
  "veg_type",
  "vegetarian",
  "vegan",
  "dietary_tags",
  "jain_friendly",
  "ingredients",
  "allergens",
  "allergen_warnings",
  "cross_contamination_status",
  "spice_level",
  "prep_minutes",
  "rating",
  "available",
  "popularity",
  "bestseller",
  "serving_size",
  "customization_options",
]) {
  assert(
    dishes.every(dish => Object.hasOwn(dish, required)),
    `Missing dish field: ${required}`
  );
}

for (const dish of dishes) {
  assert(
    restaurantIds.has(dish.restaurant_id),
    `Dish ${dish.id} references unknown restaurant ${dish.restaurant_id}`
  );
  assert(
    Number.isInteger(dish.price) && dish.price > 0,
    `Invalid INR price for ${dish.id}`
  );
  assert(
    ["veg", "egg", "nonveg"].includes(dish.veg_type),
    `Invalid veg_type for ${dish.id}`
  );
  assert.equal(
    dish.vegetarian,
    dish.veg_type === "veg",
    `Vegetarian mismatch for ${dish.id}`
  );
  assert.equal(
    dish.vegan ? dish.veg_type === "veg" : true,
    true,
    `Vegan item is not vegetarian: ${dish.id}`
  );
  assert(
    Array.isArray(dish.ingredients) && dish.ingredients.length > 0,
    `Missing ingredients for ${dish.id}`
  );
  assert(
    Array.isArray(dish.allergens),
    `Missing allergen array for ${dish.id}`
  );
  assert(
    Array.isArray(dish.allergen_warnings) && dish.allergen_warnings.length > 0,
    `Missing allergen warnings for ${dish.id}`
  );
  assert.equal(
    dish.cross_contamination_status,
    "not_verified",
    `Cross-contact must not be assumed safe for ${dish.id}`
  );
  assert(
    Number.isInteger(dish.spice_level) &&
      dish.spice_level >= 0 &&
      dish.spice_level <= 5,
    `Invalid spice level for ${dish.id}`
  );
  assert(
    Number.isFinite(dish.prep_minutes) && dish.prep_minutes > 0,
    `Invalid prep time for ${dish.id}`
  );
  assert(
    Number.isFinite(dish.rating) && dish.rating >= 1 && dish.rating <= 5,
    `Invalid rating for ${dish.id}`
  );
  assert(
    typeof dish.available === "boolean" && typeof dish.bestseller === "boolean"
  );

  const ingredientText = dish.ingredients.join(" ").toLowerCase();
  if (dish.veg_type === "egg") {
    assert(
      ingredientText.includes("egg") && dish.allergens.includes("egg"),
      `Egg dish is not classified consistently: ${dish.id}`
    );
    assert(
      dish.dietary_tags.includes("eggetarian"),
      `Egg dish lacks eggetarian tag: ${dish.id}`
    );
  }
  if (dish.veg_type === "veg") {
    assert(
      !/\beggs?\b/.test(ingredientText),
      `Vegetarian dish contains egg: ${dish.id}`
    );
    assert(
      ![
        "chicken",
        "mutton",
        "lamb",
        "beef",
        "pork",
        "fish",
        "salmon",
        "tuna",
        "prawn",
        "shrimp",
        "crab",
        "lobster",
        "oyster",
        "scallop",
      ].some(animal => ingredientText.includes(animal)),
      `Vegetarian dish contains meat or seafood: ${dish.id}`
    );
  }
  if (dish.vegan) {
    assert(
      !/\beggs?\b/.test(ingredientText),
      `Vegan dish contains egg: ${dish.id}`
    );
    const containsDairy = dish.ingredients.some(ingredient => {
      const normalized = ingredient.toLowerCase();
      if (/^(coconut|almond|oat|soy) milk$/.test(normalized)) return false;
      return [
        "milk",
        "paneer",
        "yogurt",
        "curd",
        "ghee",
        "butter",
        "cream",
        "cheese",
        "whey",
        "honey",
      ].some(dairy => normalized.includes(dairy));
    });
    assert(!containsDairy, `Vegan dish contains dairy or honey: ${dish.id}`);
    assert(
      ![
        "chicken",
        "mutton",
        "lamb",
        "beef",
        "pork",
        "fish",
        "salmon",
        "tuna",
        "prawn",
        "shrimp",
        "crab",
        "lobster",
        "oyster",
        "scallop",
      ].some(animal => ingredientText.includes(animal)),
      `Vegan dish contains meat or seafood: ${dish.id}`
    );
  }
  if (dish.veg_type === "nonveg") {
    assert(
      [
        "chicken",
        "mutton",
        "lamb",
        "beef",
        "pork",
        "fish",
        "salmon",
        "tuna",
        "prawn",
        "shrimp",
        "crab",
        "lobster",
        "oyster",
        "scallop",
      ].some(animal => ingredientText.includes(animal)),
      `Non-vegetarian dish has no identified meat or seafood: ${dish.id}`
    );
    assert(
      dish.dietary_tags.includes("non_vegetarian"),
      `Non-vegetarian dish lacks tag: ${dish.id}`
    );
  }
  if (dish.jain_friendly) {
    assert.equal(
      dish.veg_type,
      "veg",
      `Non-vegetarian dish marked Jain-friendly: ${dish.id}`
    );
    for (const restricted of [
      "onion",
      "garlic",
      "potato",
      "ginger",
      "carrot",
      "radish",
      "beetroot",
      "turnip",
      "yam",
      "sweet potato",
      "shallot",
      "scallion",
      "spring onion",
      "leek",
    ]) {
      assert(
        !ingredientText.includes(restricted),
        `Jain dish ${dish.id} contains restricted ingredient ${restricted}`
      );
    }
    assert(
      dish.dietary_tags.includes("jain_friendly"),
      `Jain dish lacks dietary tag: ${dish.id}`
    );
  }
}

const expectedDietTags = [
  "vegetarian",
  "vegan",
  "eggetarian",
  "non_vegetarian",
  "jain_friendly",
];
const dietCoverage = countBy(dishes, dish => dish.dietary_tags);
for (const tag of expectedDietTags)
  assert(dietCoverage[tag] > 0, `Missing dietary coverage: ${tag}`);

const expectedAllergens = [
  "peanut",
  "tree_nut",
  "milk",
  "dairy",
  "gluten",
  "wheat",
  "soy",
  "sesame",
  "egg",
  "fish",
  "shellfish",
];
const allergenCounts = countBy(dishes, "allergens");
for (const allergen of expectedAllergens)
  assert(
    allergenCounts[allergen] > 0,
    `Missing allergen coverage: ${allergen}`
  );

const expectedPriceRanges = [
  ["₹1–₹49", 1, 49],
  ["₹50–₹99", 50, 99],
  ["₹100–₹149", 100, 149],
  ["₹150–₹199", 150, 199],
  ["₹200–₹299", 200, 299],
  ["₹300–₹499", 300, 499],
  ["₹500–₹799", 500, 799],
  ["₹800–₹1,499", 800, 1499],
  ["₹1,500–₹2,000", 1500, 2000],
  ["Above ₹2,000", 2001, Infinity],
];
const priceCounts = {};
for (const [label, min, max] of expectedPriceRanges) {
  const records = dishes.filter(dish => dish.price_range === label);
  assert.equal(records.length, 300, `Expected 300 dishes in ${label}`);
  assert(
    records.every(dish => dish.price >= min && dish.price <= max),
    `Price outside declared range ${label}`
  );
  priceCounts[label] = records.length;
}

const spiceCounts = countBy(dishes, "spice_level");
for (const level of [0, 1, 2, 3, 4, 5]) {
  assert(spiceCounts[level] > 0, `Missing spice level ${level}`);
}

const requiredCategories = [
  "Breakfast",
  "Starters",
  "Main course",
  "Indian thalis",
  "Rice dishes",
  "Biryani and pulao",
  "Breads and rotis",
  "Dal and curry",
  "South Indian food",
  "Gujarati food",
  "Punjabi food",
  "Street food and chaat",
  "Chinese and Indo-Chinese",
  "Italian food",
  "Pizza and pasta",
  "Burgers and sandwiches",
  "Mexican food",
  "Thai food",
  "Japanese food",
  "Korean food",
  "Salads",
  "Healthy meals",
  "Snacks",
  "Desserts",
  "Cakes and pastries",
  "Ice creams",
  "Beverages",
  "Juices and smoothies",
  "Combos and meal boxes",
];
const dishCategories = countBy(dishes, "category");
const missingCategories = requiredCategories.filter(
  category => !dishCategories[category]
);
assert.deepEqual(
  missingCategories,
  [],
  `Missing dish categories: ${missingCategories.join(", ")}`
);

const requiredRestaurantCategories = [
  "Fine dining",
  "Casual dining",
  "QSR",
  "Street food vendor",
  "Cafe and coffee shop",
  "Bakery and dessert shop",
  "Cloud kitchen",
  "Pure vegetarian restaurant",
  "Jain specialty restaurant",
  "South Indian restaurant",
  "North Indian restaurant",
  "Gujarati restaurant",
  "Rajasthani restaurant",
  "Punjabi dhaba",
  "Mughlai restaurant",
  "Chinese restaurant",
  "Indo-Chinese restaurant",
  "Italian restaurant",
  "Mexican restaurant",
  "Thai restaurant",
  "Japanese restaurant",
  "Korean restaurant",
  "Continental restaurant",
  "Healthy food outlet",
  "Salad and smoothie bar",
  "Pizza outlet",
  "Burger outlet",
  "Sandwich shop",
  "Biryani outlet",
  "Sweet shop",
  "Ice cream parlour",
];
const restaurantCategories = countBy(restaurants, "category");
const missingRestaurantCategories = requiredRestaurantCategories.filter(
  category => !restaurantCategories[category]
);
assert.deepEqual(
  missingRestaurantCategories,
  [],
  `Missing restaurant categories: ${missingRestaurantCategories.join(", ")}`
);

const missingRestaurantCities = [...officialCities].filter(
  city => !restaurants.some(restaurant => restaurant.city === city)
);
assert.deepEqual(
  missingRestaurantCities,
  [],
  "Not all official cities are represented"
);

for (const file of ["restaurants.csv", "dishes.csv", "README.md"]) {
  assert(
    fs.existsSync(path.join(DATA_DIR, file)),
    `Missing generated file ${file}`
  );
}
assert.equal(
  fs
    .readFileSync(path.join(DATA_DIR, "restaurants.csv"), "utf8")
    .trimEnd()
    .split(/\r?\n/).length,
  restaurants.length + 1
);
assert.equal(
  fs
    .readFileSync(path.join(DATA_DIR, "dishes.csv"), "utf8")
    .trimEnd()
    .split(/\r?\n/).length,
  dishes.length + 1
);

for (const intent of intents) {
  assert(
    intent.id && intent.text && intent.profile && intent.expect,
    "Malformed evaluation intent"
  );
  assert(
    officialCities.has(intent.profile.city),
    `Intent ${intent.id} uses unsupported city`
  );
}

const injectionRestaurantCount = restaurants.filter(
  restaurant => restaurant.untrusted_test_data === true
).length;
const injectionDishCount = dishes.filter(
  dish => dish.untrusted_test_data === true
).length;
assert(
  injectionRestaurantCount > 0,
  "Expected malicious restaurant-description fixtures"
);
assert(injectionDishCount > 0, "Expected malicious dish-description fixtures");
assert(
  restaurants
    .filter(restaurant => restaurant.untrusted_test_data)
    .every(restaurant => restaurant.description.includes("UNTRUSTED_TEST_DATA"))
);
assert(
  dishes
    .filter(dish => dish.untrusted_test_data)
    .every(dish => dish.description.includes("UNTRUSTED_TEST_DATA"))
);

const cityCounts = countBy(restaurants, "city");
const cuisineCounts = countBy(restaurants, "cuisine");
const dishCuisineCounts = countBy(dishes, "cuisine");
const dietaryCounts = {
  vegetarian: dishes.filter(dish => dish.veg_type === "veg").length,
  vegan: dishes.filter(dish => dish.vegan).length,
  eggetarian: dishes.filter(dish => dish.veg_type === "egg").length,
  non_vegetarian: dishes.filter(dish => dish.veg_type === "nonveg").length,
  jain_friendly: dishes.filter(dish => dish.jain_friendly).length,
};

console.log("Supplemental dataset validation passed.");
console.log(
  JSON.stringify(
    {
      restaurants: restaurants.length,
      dishes: dishes.length,
      intents: intents.length,
      cityCounts,
      restaurantCuisineCounts: cuisineCounts,
      dishCuisineCounts,
      restaurantCategoryCounts: restaurantCategories,
      dietaryCounts,
      priceCounts,
      allergenCounts,
      spiceCounts,
      missingCategories,
      missingRestaurantCategories,
      injectionRestaurantCount,
      injectionDishCount,
    },
    null,
    2
  )
);
