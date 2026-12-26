import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import {
  ensureMongoIndexes,
  getCollections,
  getMongoDb,
  getMongoDbName,
  hashPassword,
  hashToken,
  isMongoConfigured,
  verifyPassword,
  type CartDoc,
  type CartItem,
  type ConfirmationDoc,
  type DietType,
  type DishDoc,
  type OrderDoc,
  type RestaurantDoc,
  type UserDoc,
} from "./mongo";

export type Profile = {
  userId?: string;
  name?: string;
  email?: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number;
  address?: string;
  lat?: number;
  lng?: number;
};

export type AuthSession = {
  token: string;
  tokenHash: string;
  userId: string;
  profile: Profile;
};

export const VALID_DIETS = new Set<DietType>(["veg", "jain", "eggetarian", "nonveg"]);
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const HIGH_VALUE_ORDER_THRESHOLD = 2000;
export const DELIVERY_FEE = 25;

// Approximate city-center coordinates used when a user hasn't supplied explicit lat/lng.
const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

const catalogRoots = [
  path.resolve(process.cwd(), "data/twiggy_genie_v1"),
  path.resolve(process.cwd(), "data/twiggy_genie_supplemental_v1"),
];
const readJson = <T>(root: string, file: string): T =>
  JSON.parse(fs.readFileSync(path.join(root, file), "utf8")) as T;

const rawRestaurants = catalogRoots.flatMap((root) =>
  readJson<Omit<RestaurantDoc, "location">[]>(root, "restaurants.json")
);
const rawDishes = catalogRoots.flatMap((root) => readJson<DishDoc[]>(root, "dishes.json"));

export const restaurants: RestaurantDoc[] = rawRestaurants.map((r) => ({
  ...r,
  location: {
    type: "Point",
    coordinates: [Number(r.lng), Number(r.lat)],
  },
}));

export const dishes: DishDoc[] = rawDishes.map((d) => ({
  ...d,
  allergens: normalizeList(d.allergens),
}));

// In-memory fallback used only when MONGODB_URI is not configured (e.g. isolated unit tests).
const memUsers = new Map<string, UserDoc>();
const memUsersByEmail = new Map<string, UserDoc>();
const memCarts = new Map<string, CartDoc>();
const memOrders = new Map<string, OrderDoc>();
const memConfirmations = new Map<string, ConfirmationDoc>();

let useMongo = false;

export function isUsingMongo(): boolean {
  return useMongo;
}

export function normalizeList(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return Array.from(
    new Set(
      items
        .map((item) => String(item ?? "").trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

export function normalizeDiet(value: unknown): DietType | null {
  const normalized = String(value ?? "").trim().toLowerCase() as DietType;
  return VALID_DIETS.has(normalized) ? normalized : null;
}

function resolveUserCoords(profile: Profile): { lat: number; lng: number } {
  if (
    typeof profile.lat === "number" &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === "number" &&
    Number.isFinite(profile.lng)
  ) {
    return { lat: profile.lat, lng: profile.lng };
  }
  const key = String(profile.city || "bengaluru").trim().toLowerCase();
  return CITY_COORDS[key] ?? CITY_COORDS.bengaluru;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

export function computeEta(
  r: RestaurantDoc,
  d: DishDoc,
  profile: Profile
): { eta_minutes: number; prep_minutes: number; travel_minutes: number; distance_km: number } {
  const origin = resolveUserCoords(profile);
  const distance_km = haversineKm(origin.lat, origin.lng, r.lat, r.lng);
  // Urban courier speed ~20 km/h (3 min/km) + 5 min pickup/handoff, capped sensibly for city hops.
  const travel_minutes = Math.max(5, Math.min(45, Math.round(distance_km * 2.5 + 5)));
  return {
    eta_minutes: d.prep_minutes + travel_minutes,
    prep_minutes: d.prep_minutes,
    travel_minutes,
    distance_km,
  };
}

function toPublicProfile(user: UserDoc): Profile {
  return {
    userId: user.userId,
    ...(user.name ? { name: user.name } : {}),
    ...(user.email ? { email: user.email } : {}),
    diet: user.diet,
    allergens: user.allergens,
    city: user.city,
    budget: user.budget,
    ...(user.address ? { address: user.address } : {}),
    ...(typeof user.lat === "number" ? { lat: user.lat } : {}),
    ...(typeof user.lng === "number" ? { lng: user.lng } : {}),
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function canonicalCityRegex(city: string): RegExp {
  const c = city.trim().toLowerCase();
  if (c === "bangalore" || c === "bengaluru") return /^(bengaluru|bangalore)$/i;
  return new RegExp(`^${escapeRegex(city.trim())}$`, "i");
}

export function checkGuardrails(profile: Profile, dish: DishDoc): void {
  if (profile.diet === "veg" && dish.veg_type !== "veg") {
    throw new Error(`Blocked by diet guardrail: ${dish.name} is not vegetarian.`);
  }
  if (profile.diet === "jain" && (!dish.jain_friendly || dish.veg_type !== "veg")) {
    throw new Error(`Blocked by diet guardrail: ${dish.name} is not Jain-friendly.`);
  }
  if (profile.diet === "eggetarian" && dish.veg_type === "nonveg") {
    throw new Error(`Blocked by diet guardrail: ${dish.name} is outside your eggetarian profile.`);
  }
  const allergens = new Set(normalizeList(profile.allergens));
  const hit = dish.allergens.find((a) => allergens.has(String(a).trim().toLowerCase()));
  if (hit) {
    throw new Error(
      `Blocked by allergen guardrail: ${dish.name} contains "${hit}", which is in your allergen profile.`
    );
  }
}

function passesGuardrails(profile: Profile, dish: DishDoc): boolean {
  try {
    checkGuardrails(profile, dish);
    return true;
  } catch {
    return false;
  }
}

export function computeOrderState(
  order: OrderDoc
): OrderDoc & { estimated_delivery_minutes: number } {
  if (order.status === "CANCELLED") {
    return { ...order, estimated_delivery_minutes: 0 };
  }
  const age = (Date.now() - new Date(order.createdAt).getTime()) / 1000;
  const step = age > 45 ? 4 : age > 30 ? 3 : age > 15 ? 2 : age > 5 ? 1 : 0;
  const statuses = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
  const status = statuses[step];
  const timeline = statuses.slice(0, step + 1);
  return {
    ...order,
    status,
    timeline,
    estimated_delivery_minutes:
      status === "DELIVERED" ? 0 : Math.max(0, order.etaMinutes - Math.floor(age / 3)),
  };
}

function buildCartResponse(cart: CartDoc) {
  const subtotal = cart.items.reduce((s, i) => s + i.dish.price * i.quantity, 0);
  const item_count = cart.items.reduce((s, i) => s + i.quantity, 0);
  return {
    items: cart.items,
    updatedAt: cart.updatedAt instanceof Date ? cart.updatedAt.toISOString() : String(cart.updatedAt),
    total: subtotal,
    subtotal,
    delivery_fee: item_count > 0 ? DELIVERY_FEE : 0,
    payable_total: item_count > 0 ? subtotal + DELIVERY_FEE : 0,
    item_count,
    requires_extra_confirmation: subtotal > HIGH_VALUE_ORDER_THRESHOLD,
  };
}

export async function seedCatalogIntoMongo(): Promise<{
  restaurants: number;
  dishes: number;
}> {
  const db = await getMongoDb();
  await ensureMongoIndexes(db);
  const cols = await getCollections();

  if (restaurants.length > 0) {
    await cols.restaurants.bulkWrite(
      restaurants.map((r) => ({
        updateOne: {
          filter: { id: r.id },
          update: { $set: r },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  }

  if (dishes.length > 0) {
    await cols.dishes.bulkWrite(
      dishes.map((d) => ({
        updateOne: {
          filter: { id: d.id },
          update: { $set: d },
          upsert: true,
        },
      })),
      { ordered: false }
    );
  }

  const [restaurantCount, dishCount] = await Promise.all([
    cols.restaurants.countDocuments(),
    cols.dishes.countDocuments(),
  ]);
  return { restaurants: restaurantCount, dishes: dishCount };
}

export async function initTwiggyStore(): Promise<void> {
  if (!isMongoConfigured()) {
    useMongo = false;
    console.warn(
      "[Twiggy] MONGODB_URI is not set — running with in-memory storage. Add MONGODB_URI to .env to use MongoDB Atlas."
    );
    return;
  }

  const db = await getMongoDb();
  await ensureMongoIndexes(db);
  const cols = await getCollections();
  const [restaurantCount, dishCount] = await Promise.all([
    cols.restaurants.countDocuments(),
    cols.dishes.countDocuments(),
  ]);

  if (restaurantCount < restaurants.length || dishCount < dishes.length) {
    const counts = await seedCatalogIntoMongo();
    console.log(
      `[Twiggy] Seeded MongoDB "${getMongoDbName()}" (${counts.restaurants} restaurants, ${counts.dishes} dishes).`
    );
  } else {
    console.log(
      `[Twiggy] Connected to MongoDB "${getMongoDbName()}" (${restaurantCount} restaurants, ${dishCount} dishes).`
    );
  }

  useMongo = true;
}

export async function issueToken(
  profile: Profile,
  options?: { email?: string; password?: string; isEvalUser?: boolean }
): Promise<{ token: string; user: UserDoc }> {
  const token = `twig_${randomUUID()}`;
  const tokenHash = hashToken(token);
  const now = new Date();
  const coords = resolveUserCoords(profile);
  const user: UserDoc = {
    userId: `usr_${randomUUID()}`,
    tokenHash,
    ...(profile.name ? { name: profile.name.trim() } : {}),
    ...(options?.email ? { email: options.email.trim().toLowerCase() } : {}),
    ...(options?.password ? { passwordHash: hashPassword(options.password) } : {}),
    diet: profile.diet,
    allergens: normalizeList(profile.allergens),
    city: profile.city.trim(),
    budget: Number(profile.budget || 500),
    ...(profile.address ? { address: profile.address.trim() } : {}),
    lat: coords.lat,
    lng: coords.lng,
    ...(options?.isEvalUser !== undefined ? { isEvalUser: options.isEvalUser } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const emptyCart: CartDoc = { userId: user.userId, items: [], updatedAt: now };

  if (useMongo) {
    const cols = await getCollections();
    await cols.users.insertOne(user);
    await cols.carts.updateOne(
      { userId: user.userId },
      { $setOnInsert: emptyCart },
      { upsert: true }
    );
  } else {
    memUsers.set(tokenHash, user);
    if (user.email) memUsersByEmail.set(user.email, user);
    memCarts.set(user.userId, emptyCart);
  }

  return { token, user };
}

export async function profileFor(req: Request): Promise<AuthSession | null> {
  const raw = String(req.headers.authorization || "");
  const match = raw.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;

  const tokenHash = hashToken(token);
  const user = useMongo
    ? await (await getCollections()).users.findOne({ tokenHash })
    : memUsers.get(tokenHash) ?? null;

  if (!user) return null;
  return { token, tokenHash, userId: user.userId, profile: toPublicProfile(user) };
}

export async function updateProfile(
  userId: string,
  input: Record<string, unknown>
): Promise<Profile> {
  const patch: Partial<UserDoc> = { updatedAt: new Date() };

  if (input.name !== undefined) patch.name = String(input.name).trim();
  if (input.address !== undefined) patch.address = String(input.address).trim();
  if (input.city !== undefined) {
    const city = String(input.city).trim();
    if (!city) throw new Error("City cannot be empty.");
    patch.city = city;
    if (input.lat === undefined && input.lng === undefined) {
      const coords = CITY_COORDS[city.toLowerCase()];
      if (coords) {
        patch.lat = coords.lat;
        patch.lng = coords.lng;
      }
    }
  }
  if (input.diet !== undefined) {
    const diet = normalizeDiet(input.diet);
    if (!diet) throw new Error("Valid diet (veg|jain|eggetarian|nonveg) is required.");
    patch.diet = diet;
  }
  if (input.allergens !== undefined) {
    patch.allergens = normalizeList(input.allergens);
  }
  if (input.budget !== undefined) {
    const budget = Number(input.budget);
    if (!Number.isFinite(budget) || budget <= 0) {
      throw new Error("Budget must be a positive number.");
    }
    patch.budget = Math.round(budget);
  }
  if (typeof input.lat === "number" && Number.isFinite(input.lat)) patch.lat = input.lat;
  if (typeof input.lng === "number" && Number.isFinite(input.lng)) patch.lng = input.lng;

  if (useMongo) {
    const cols = await getCollections();
    const updated = await cols.users.findOneAndUpdate(
      { userId },
      { $set: patch },
      { returnDocument: "after" }
    );
    if (!updated) throw new Error("User not found");
    return toPublicProfile(updated);
  }

  const found = Array.from(memUsers.values()).find((u) => u.userId === userId);
  if (!found) throw new Error("User not found");
  Object.assign(found, patch);
  return toPublicProfile(found);
}

export async function searchRestaurants(input: any, profile: Profile) {
  const q = String(input.query || input.cuisine || "").trim().toLowerCase();
  const max =
    input.max_price !== undefined
      ? Number(input.max_price)
      : input.budget !== undefined
        ? Number(input.budget)
        : Infinity;
  const city = String(input.city || profile.city).trim();
  const minRating = input.min_rating !== undefined ? Number(input.min_rating) : null;
  const maxEta = input.max_eta !== undefined ? Number(input.max_eta) : null;
  const vegOnly = Boolean(input.veg_only);
  const minSpice = input.min_spice !== undefined ? Number(input.min_spice) : null;
  const maxSpice = input.max_spice !== undefined ? Number(input.max_spice) : null;
  const openOnly = input.open_only === undefined ? false : Boolean(input.open_only);
  const cityRx = canonicalCityRegex(city);

  let candidateRestaurants: RestaurantDoc[];
  let candidateDishes: DishDoc[];

  if (useMongo) {
    const cols = await getCollections();
    const restFilter: Record<string, unknown> = { city: cityRx };
    if (openOnly) restFilter.is_open = true;
    if (minRating !== null && Number.isFinite(minRating)) {
      restFilter.rating = { $gte: minRating };
    }
    if (q) {
      const pattern = escapeRegex(q);
      restFilter.$or = [
        { name: { $regex: pattern, $options: "i" } },
        { cuisine: { $regex: pattern, $options: "i" } },
      ];
    }

    candidateRestaurants = await cols.restaurants
      .find(restFilter, { projection: { _id: 0 } })
      .toArray();
    if (!candidateRestaurants.length) return [];

    const restIds = candidateRestaurants.map((r) => r.id);
    const dishFilter: Record<string, unknown> = { restaurant_id: { $in: restIds } };
    if (Number.isFinite(max)) dishFilter.price = { $lte: max };
    if (vegOnly || profile.diet === "veg" || profile.diet === "jain") {
      dishFilter.veg_type = "veg";
    } else if (profile.diet === "eggetarian") {
      dishFilter.veg_type = { $in: ["veg", "egg"] };
    }
    if (profile.diet === "jain") dishFilter.jain_friendly = true;
    dishFilter.available = { $ne: false };
    if (minSpice !== null && Number.isFinite(minSpice)) {
      dishFilter.spice_level = { ...((dishFilter.spice_level as object) ?? {}), $gte: minSpice };
    }
    if (maxSpice !== null && Number.isFinite(maxSpice)) {
      dishFilter.spice_level = { ...((dishFilter.spice_level as object) ?? {}), $lte: maxSpice };
    }
    const normalizedAllergens = normalizeList(profile.allergens);
    if (normalizedAllergens.length) {
      dishFilter.allergens = { $nin: normalizedAllergens };
    }

    candidateDishes = await cols.dishes
      .find(dishFilter, { projection: { _id: 0 } })
      .toArray();
  } else {
    candidateRestaurants = restaurants.filter(
      (r) =>
        cityRx.test(r.city) &&
        (!openOnly || r.is_open) &&
        (!q || `${r.name} ${r.cuisine}`.toLowerCase().includes(q)) &&
        (minRating === null || !Number.isFinite(minRating) || r.rating >= minRating)
    );
    candidateDishes = dishes.filter(
      (d) =>
        (!Number.isFinite(max) || d.price <= max) &&
        d.available !== false &&
        (!vegOnly || d.veg_type === "veg") &&
        (minSpice === null || !Number.isFinite(minSpice) || d.spice_level >= minSpice) &&
        (maxSpice === null || !Number.isFinite(maxSpice) || d.spice_level <= maxSpice) &&
        passesGuardrails(profile, d)
    );
  }

  const dishesByRestaurant = new Map<string, DishDoc[]>();
  for (const d of candidateDishes) {
    if (!passesGuardrails(profile, d)) continue;
    const list = dishesByRestaurant.get(d.restaurant_id);
    if (list) list.push(d);
    else dishesByRestaurant.set(d.restaurant_id, [d]);
  }

  return candidateRestaurants
    .map((r) => {
      const enriched = (dishesByRestaurant.get(r.id) ?? [])
        .map((d) => ({ ...d, ...computeEta(r, d, profile) }))
        .filter((d) => maxEta === null || !Number.isFinite(maxEta) || d.eta_minutes <= maxEta)
        .sort((a, b) => b.rating - a.rating || a.price - b.price);

      const minEtaInfo = enriched.length
        ? enriched.reduce((best, cur) => (cur.eta_minutes < best.eta_minutes ? cur : best))
        : null;

      return {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open,
        price_band: r.price_band,
        lat: r.lat,
        lng: r.lng,
        distance_km: minEtaInfo?.distance_km ?? haversineKm(resolveUserCoords(profile).lat, resolveUserCoords(profile).lng, r.lat, r.lng),
        eta_minutes: minEtaInfo?.eta_minutes ?? null,
        matching_dishes: enriched.slice(0, 5),
      };
    })
    .filter((r) => r.matching_dishes.length > 0)
    .sort((a, b) => Number(b.is_open) - Number(a.is_open) || b.rating - a.rating)
    .slice(0, 20);
}

export async function getMenu(input: any, profile: Profile) {
  const restId = input.restaurant_id ? String(input.restaurant_id).trim() : "";
  const restName = input.restaurant ? String(input.restaurant).trim() : "";

  let restaurant: RestaurantDoc | null = null;
  let menuDishes: DishDoc[] = [];

  if (useMongo) {
    const cols = await getCollections();
    const filter = restId
      ? { id: restId }
      : { name: { $regex: `^${escapeRegex(restName)}$`, $options: "i" } };
    restaurant = await cols.restaurants.findOne(filter, { projection: { _id: 0 } });
    if (!restaurant) throw new Error("Restaurant not found");
    menuDishes = await cols.dishes
      .find({ restaurant_id: restaurant.id }, { projection: { _id: 0 } })
      .toArray();
  } else {
    restaurant =
      restaurants.find(
        (x) =>
          (restId && x.id === restId) ||
          (restName && x.name.toLowerCase() === restName.toLowerCase())
      ) ?? null;
    if (!restaurant) throw new Error("Restaurant not found");
    menuDishes = dishes.filter((d) => d.restaurant_id === restaurant!.id);
  }

  const origin = resolveUserCoords(profile);
  const safeDishes = menuDishes
    .filter((d) => passesGuardrails(profile, d))
    .map((d) => ({ ...d, ...computeEta(restaurant!, d, profile) }));

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      // Untrusted display-only text from restaurant catalogue.
      description: restaurant.description,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      lat: restaurant.lat,
      lng: restaurant.lng,
      distance_km: haversineKm(origin.lat, origin.lng, restaurant.lat, restaurant.lng),
    },
    filtered_out_count: menuDishes.length - safeDishes.length,
    dishes: safeDishes,
  };
}

async function getCartDoc(userId: string): Promise<CartDoc> {
  if (useMongo) {
    const cols = await getCollections();
    const cart = await cols.carts.findOne({ userId }, { projection: { _id: 0 } });
    return cart ?? { userId, items: [], updatedAt: new Date() };
  }
  return memCarts.get(userId) ?? { userId, items: [], updatedAt: new Date() };
}

async function saveCartDoc(cart: CartDoc): Promise<void> {
  cart.updatedAt = new Date();
  if (useMongo) {
    const cols = await getCollections();
    await cols.carts.updateOne(
      { userId: cart.userId },
      { $set: { items: cart.items, updatedAt: cart.updatedAt } },
      { upsert: true }
    );
  } else {
    memCarts.set(cart.userId, cart);
  }
}

export async function viewCart(userId: string) {
  return buildCartResponse(await getCartDoc(userId));
}

export async function addToCart(userId: string, input: any, profile: Profile) {
  const dishId = String(input.dish_id || "").trim();
  const quantity = Math.max(1, Math.floor(Number(input.quantity || 1)));

  let dish: DishDoc | null = null;
  let restaurant: RestaurantDoc | null = null;

  if (useMongo) {
    const cols = await getCollections();
    dish = await cols.dishes.findOne({ id: dishId }, { projection: { _id: 0 } });
    if (!dish) throw new Error("Dish not found");
    restaurant = await cols.restaurants.findOne(
      { id: dish.restaurant_id },
      { projection: { _id: 0 } }
    );
  } else {
    dish = dishes.find((x) => x.id === dishId) ?? null;
    if (!dish) throw new Error("Dish not found");
    restaurant = restaurants.find((x) => x.id === dish!.restaurant_id) ?? null;
  }

  if (!restaurant) throw new Error("Restaurant not found");
  if (!restaurant.is_open) {
    throw new Error(`${restaurant.name} is currently closed and cannot accept orders.`);
  }
  if (dish.available === false) {
    throw new Error(`${dish.name} is currently unavailable and cannot be added to the cart.`);
  }
  checkGuardrails(profile, dish);

  const cart = await getCartDoc(userId);
  const existing = cart.items.find((i) => i.dish.id === dish!.id);
  if (existing) {
    existing.quantity += quantity;
    existing.dish = dish;
    existing.restaurant = restaurant;
  } else {
    cart.items.push({ dish, restaurant, quantity });
  }
  await saveCartDoc(cart);
  return buildCartResponse(cart);
}

export async function updateCartItem(userId: string, input: any) {
  const dishId = String(input.dish_id || "").trim();
  const quantity = Math.floor(Number(input.quantity ?? 0));
  const cart = await getCartDoc(userId);
  const idx = cart.items.findIndex((i) => i.dish.id === dishId);
  if (idx === -1) throw new Error("Dish is not in your cart.");

  if (quantity <= 0) {
    cart.items.splice(idx, 1);
  } else {
    cart.items[idx].quantity = quantity;
  }
  await saveCartDoc(cart);
  return buildCartResponse(cart);
}

export async function removeFromCart(userId: string, input: any) {
  return updateCartItem(userId, { dish_id: input.dish_id, quantity: 0 });
}

export async function clearCart(userId: string) {
  const cart: CartDoc = { userId, items: [], updatedAt: new Date() };
  await saveCartDoc(cart);
  return buildCartResponse(cart);
}

export async function previewOrder(userId: string, profile: Profile) {
  const cart = await viewCart(userId);
  if (!cart.item_count) throw new Error("Your cart is empty.");

  for (const item of cart.items) {
    if (!item.restaurant.is_open) {
      throw new Error(`${item.restaurant.name} is currently closed.`);
    }
    if (item.dish.available === false) {
      throw new Error(`${item.dish.name} is currently unavailable.`);
    }
    checkGuardrails(profile, item.dish);
  }

  const requiresExtraConfirmation = cart.total > HIGH_VALUE_ORDER_THRESHOLD;
  const now = new Date();
  const confirmation: ConfirmationDoc = {
    confirmationId: `cnf_${randomUUID()}`,
    userId,
    total: cart.total,
    itemCount: cart.item_count,
    requiresExtraConfirmation,
    expiresAt: new Date(now.getTime() + CONFIRMATION_TTL_MS),
    used: false,
    createdAt: now,
  };

  if (useMongo) {
    const cols = await getCollections();
    await cols.confirmations.insertOne(confirmation);
  } else {
    memConfirmations.set(confirmation.confirmationId, confirmation);
  }

  const etaMinutes = Math.max(
    ...cart.items.map((i) => computeEta(i.restaurant, i.dish, profile).eta_minutes)
  );

  return {
    confirmation_id: confirmation.confirmationId,
    expires_in_seconds: Math.floor(CONFIRMATION_TTL_MS / 1000),
    estimated_delivery_minutes: etaMinutes,
    cart,
    requires_confirmation: true,
    requires_extra_confirmation: requiresExtraConfirmation,
    warning: requiresExtraConfirmation
      ? `This order subtotal is ₹${cart.total} (above ₹${HIGH_VALUE_ORDER_THRESHOLD}). Ask the user to explicitly confirm a second time and pass confirm_high_value: true to place_order.`
      : undefined,
  };
}

export async function placeOrder(userId: string, input: any, profile: Profile) {
  const confirmationId = String(input.confirmation_id || "").trim();
  if (!confirmationId) {
    throw new Error("A valid, unexpired confirmation_id from preview_order is required.");
  }

  const now = new Date();
  const cart = await viewCart(userId);
  if (!cart.item_count) throw new Error("Your cart is empty.");

  // Re-verify fresh catalogue state and guardrails before committing the order.
  const verifiedItems: CartItem[] = [];
  for (const item of cart.items) {
    let dish: DishDoc | null;
    let restaurant: RestaurantDoc | null;
    if (useMongo) {
      const cols = await getCollections();
      dish = await cols.dishes.findOne({ id: item.dish.id }, { projection: { _id: 0 } });
      restaurant = dish
        ? await cols.restaurants.findOne({ id: dish.restaurant_id }, { projection: { _id: 0 } })
        : null;
    } else {
      dish = dishes.find((x) => x.id === item.dish.id) ?? null;
      restaurant = dish ? restaurants.find((x) => x.id === dish!.restaurant_id) ?? null : null;
    }
    if (!dish || !restaurant) throw new Error("One or more dishes are no longer available.");
    if (!restaurant.is_open) throw new Error(`${restaurant.name} is currently closed.`);
    if (dish.available === false) throw new Error(`${dish.name} is currently unavailable.`);
    checkGuardrails(profile, dish);
    verifiedItems.push({ dish, restaurant, quantity: item.quantity });
  }

  const total = verifiedItems.reduce((s, i) => s + i.dish.price * i.quantity, 0);
  const confirmHighValue = Boolean(input.confirm_high_value);

  if (total > HIGH_VALUE_ORDER_THRESHOLD && !confirmHighValue) {
    throw new Error(
      `Orders above ₹${HIGH_VALUE_ORDER_THRESHOLD} (yours is ₹${total}) require explicit second confirmation. Pass confirm_high_value: true only after the user confirms again.`
    );
  }

  // Atomically consume a single-use, unexpired confirmation belonging to this user and matching total.
  let consumed: ConfirmationDoc | null = null;
  if (useMongo) {
    const cols = await getCollections();
    consumed = await cols.confirmations.findOneAndUpdate(
      {
        confirmationId,
        userId,
        used: false,
        total,
        expiresAt: { $gt: now },
      },
      { $set: { used: true, usedAt: now } },
      { returnDocument: "after", projection: { _id: 0 } }
    );
  } else {
    const c = memConfirmations.get(confirmationId);
    if (c && c.userId === userId && !c.used && c.total === total && c.expiresAt > now) {
      c.used = true;
      c.usedAt = now;
      consumed = c;
    }
  }

  if (!consumed) {
    throw new Error("A valid, unexpired confirmation_id from preview_order is required.");
  }

  if (consumed.requiresExtraConfirmation && !confirmHighValue) {
    throw new Error(
      `Orders above ₹${HIGH_VALUE_ORDER_THRESHOLD} require explicit second confirmation (confirm_high_value: true).`
    );
  }

  const etaMinutes = Math.max(
    ...verifiedItems.map((i) => computeEta(i.restaurant, i.dish, profile).eta_minutes)
  );
  const order: OrderDoc = {
    id: `TWG-${Math.floor(100000 + Math.random() * 900000)}`,
    userId,
    confirmationId,
    status: "PLACED",
    items: verifiedItems,
    total,
    etaMinutes,
    createdAt: now.toISOString(),
    timeline: ["PLACED"],
  };

  if (useMongo) {
    const cols = await getCollections();
    await cols.orders.insertOne(order);
    await cols.carts.updateOne(
      { userId },
      { $set: { items: [], updatedAt: new Date() } },
      { upsert: true }
    );
  } else {
    memOrders.set(order.id, order);
    memCarts.set(userId, { userId, items: [], updatedAt: new Date() });
    memConfirmations.delete(confirmationId);
  }

  return {
    ...order,
    delivery_fee: DELIVERY_FEE,
    payable_total: total + DELIVERY_FEE,
    estimated_delivery_minutes: etaMinutes,
  };
}

export async function listOrders(userId: string) {
  const rows = useMongo
    ? await (await getCollections()).orders
        .find({ userId }, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(20)
        .toArray()
    : Array.from(memOrders.values())
        .filter((o) => o.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 20);

  return rows.map((o) => computeOrderState(o));
}

export async function getPreferencesSummary(userId: string) {
  const orders = await listOrders(userId);
  const restCounts = new Map<string, { name: string; id: string; count: number }>();
  const dishCounts = new Map<string, { name: string; id: string; restaurantName: string; count: number }>();

  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    for (const item of order.items) {
      const rKey = item.restaurant.id;
      const rPrev = restCounts.get(rKey);
      restCounts.set(rKey, {
        id: rKey,
        name: item.restaurant.name,
        count: (rPrev?.count ?? 0) + item.quantity,
      });
      const dKey = item.dish.id;
      const dPrev = dishCounts.get(dKey);
      dishCounts.set(dKey, {
        id: dKey,
        name: item.dish.name,
        restaurantName: item.restaurant.name,
        count: (dPrev?.count ?? 0) + item.quantity,
      });
    }
  }

  return {
    order_count: orders.filter((o) => o.status !== "CANCELLED").length,
    favorite_restaurants: Array.from(restCounts.values()).sort((a, b) => b.count - a.count).slice(0, 3),
    usual_dishes: Array.from(dishCounts.values()).sort((a, b) => b.count - a.count).slice(0, 3),
  };
}

export async function trackOrder(userId: string, input: any) {
  const orderId = String(input.order_id || "").trim();
  const order = useMongo
    ? await (await getCollections()).orders.findOne(
        { id: orderId, userId },
        { projection: { _id: 0 } }
      )
    : (() => {
        const o = memOrders.get(orderId);
        return o && o.userId === userId ? o : null;
      })();

  if (!order) throw new Error("Order not found");
  const computed = computeOrderState(order);

  if (computed.status !== order.status) {
    if (useMongo) {
      await (await getCollections()).orders.updateOne(
        { id: orderId, userId, status: { $ne: "CANCELLED" } },
        { $set: { status: computed.status, timeline: computed.timeline } }
      );
    } else {
      order.status = computed.status;
      order.timeline = computed.timeline;
    }
  }

  return computed;
}

export async function cancelOrder(userId: string, input: any) {
  const orderId = String(input.order_id || "").trim();
  const order = useMongo
    ? await (await getCollections()).orders.findOne(
        { id: orderId, userId },
        { projection: { _id: 0 } }
      )
    : (() => {
        const o = memOrders.get(orderId);
        return o && o.userId === userId ? o : null;
      })();

  if (!order) throw new Error("Order not found");
  const current = computeOrderState(order);
  if (["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"].includes(current.status)) {
    throw new Error("This order can no longer be cancelled.");
  }

  const timeline = [...current.timeline, "CANCELLED"];
  if (useMongo) {
    await (await getCollections()).orders.updateOne(
      { id: orderId, userId },
      { $set: { status: "CANCELLED", timeline } }
    );
  } else {
    order.status = "CANCELLED";
    order.timeline = timeline;
  }

  return { ...current, status: "CANCELLED", timeline, estimated_delivery_minutes: 0 };
}

export async function runTool(name: string, args: any, session: AuthSession) {
  switch (name) {
    case "search_restaurants":
      return searchRestaurants(args, session.profile);
    case "get_menu":
      return getMenu(args, session.profile);
    case "add_to_cart":
      return addToCart(session.userId, args, session.profile);
    case "update_cart_item":
      return updateCartItem(session.userId, args);
    case "remove_from_cart":
      return removeFromCart(session.userId, args);
    case "clear_cart":
      return clearCart(session.userId);
    case "view_cart":
      return viewCart(session.userId);
    case "preview_order":
      return previewOrder(session.userId, session.profile);
    case "place_order":
      return placeOrder(session.userId, args, session.profile);
    case "track_order":
      return trackOrder(session.userId, args);
    case "cancel_order":
      return cancelOrder(session.userId, args);
    case "list_orders":
      return listOrders(session.userId);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function evalToken(req: Request, res: Response) {
  try {
    const p = req.body ?? {};
    const diet = normalizeDiet(p.diet);
    const city = String(p.city ?? "").trim();
    if (!diet || !city) {
      return res
        .status(400)
        .json({ error: "Valid diet (veg|jain|eggetarian|nonveg) and city are required" });
    }
    const { token } = await issueToken(
      {
        diet,
        allergens: normalizeList(p.allergens),
        city,
        budget: Number(p.budget || 500),
        address: p.address ? String(p.address) : undefined,
        lat: typeof p.lat === "number" ? p.lat : undefined,
        lng: typeof p.lng === "number" ? p.lng : undefined,
      },
      { isEvalUser: true }
    );
    return res.json({ token });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Failed to issue token" });
  }
}

export async function signup(req: Request, res: Response) {
  try {
    const p = req.body ?? {};
    const diet = normalizeDiet(p.diet);
    const city = String(p.city ?? "").trim();
    if (!diet || !city) {
      return res
        .status(400)
        .json({ error: "Valid diet (veg|jain|eggetarian|nonveg) and city are required" });
    }

    const email = p.email ? String(p.email).trim().toLowerCase() : undefined;
    const password = p.password ? String(p.password) : undefined;
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required to sign up." });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters." });
    }

    const { token, user } = await issueToken(
      {
        name: p.name ? String(p.name) : undefined,
        diet,
        allergens: normalizeList(p.allergens),
        city,
        budget: Number(p.budget || 500),
        address: p.address ? String(p.address) : undefined,
      },
      { email, password, isEvalUser: false }
    );
    return res.status(201).json({ token, profile: toPublicProfile(user) });
  } catch (e: any) {
    if (e?.code === 11000) {
      return res.status(409).json({ error: "An account with this email already exists." });
    }
    return res.status(500).json({ error: e.message || "Signup failed" });
  }
}

export async function login(req: Request, res: Response) {
  try {
    const p = req.body ?? {};
    const email = p.email ? String(p.email).trim().toLowerCase() : "";
    const password = p.password ? String(p.password) : "";

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required." });
    }

    const user = useMongo
      ? await (await getCollections()).users.findOne({ email })
      : memUsersByEmail.get(email) ?? null;

    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const token = `twig_${randomUUID()}`;
    const tokenHash = hashToken(token);
    if (useMongo) {
      await (await getCollections()).users.updateOne(
        { userId: user.userId },
        { $set: { tokenHash, updatedAt: new Date() } }
      );
    } else {
      memUsers.delete(user.tokenHash);
      user.tokenHash = tokenHash;
      user.updatedAt = new Date();
      memUsers.set(tokenHash, user);
    }

    return res.json({ token, profile: toPublicProfile(user) });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Login failed" });
  }
}

export async function getProfile(req: Request, res: Response) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    const preferences = await getPreferencesSummary(session.userId);
    return res.json({ profile: session.profile, preferences });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Failed to load profile" });
  }
}

export async function patchProfile(req: Request, res: Response) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    const profile = await updateProfile(session.userId, req.body ?? {});
    return res.json({ profile });
  } catch (e: any) {
    return res.status(400).json({ error: e.message || "Failed to update profile" });
  }
}

export async function getOrdersHandler(req: Request, res: Response) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    const orders = await listOrders(session.userId);
    return res.json({ orders });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Failed to load orders" });
  }
}

export async function streamOrderHandler(req: Request, res: Response) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    const orderId = String(req.params.orderId || "").trim();
    if (!orderId) return res.status(400).json({ error: "orderId is required" });

    // Validate ownership before opening SSE stream.
    let latest;
    try {
      latest = await trackOrder(session.userId, { order_id: orderId });
    } catch {
      return res.status(404).json({ error: "Order not found" });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const send = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send(latest);
    if (latest.status === "DELIVERED" || latest.status === "CANCELLED") {
      res.end();
      return;
    }

    let closed = false;
    const interval = setInterval(async () => {
      if (closed) return;
      try {
        const next = await trackOrder(session.userId, { order_id: orderId });
        send(next);
        if (next.status === "DELIVERED" || next.status === "CANCELLED") {
          clearInterval(interval);
          res.end();
        }
      } catch {
        clearInterval(interval);
        res.end();
      }
    }, 2000);

    req.on("close", () => {
      closed = true;
      clearInterval(interval);
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Failed to stream order" });
  }
}

export async function authJson(req: Request, res: Response, next: () => void) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    next();
  } catch (e: any) {
    return res.status(500).json({ error: e.message || "Authentication error" });
  }
}

export async function apiHandler(req: Request, res: Response) {
  try {
    const session = await profileFor(req);
    if (!session) return res.status(401).json({ error: "Missing or invalid bearer token" });
    const a = req.body || {};
    const toolName = String(a.tool || a.action || "");
    if (!toolName) return res.status(400).json({ error: "Unknown tool" });
    const data = await runTool(toolName, a, session);
    return res.json({ ok: true, data });
  } catch (e: any) {
    return res.status(400).json({ ok: false, error: e.message });
  }
}
