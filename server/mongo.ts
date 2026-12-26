import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { Collection, Db, MongoClient } from "mongodb";

export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export interface GeoPoint {
  type: "Point";
  coordinates: [number, number]; // [lng, lat]
}

export interface RestaurantDoc {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  category?: string;
  neighborhood?: string;
  lat: number;
  lng: number;
  location: GeoPoint;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  avg_prep_minutes?: number;
  delivery_available?: boolean;
  opening_time?: string;
  closing_time?: string;
  current_status?: "open" | "closed";
  min_order_value?: number;
  delivery_fee?: number;
  price_category?: string;
  vegetarian_available?: boolean;
  jain_friendly_available?: boolean;
  untrusted_test_data?: boolean;
}

export interface DishDoc {
  id: string;
  restaurant_id: string;
  name: string;
  description?: string;
  category?: string;
  cuisine?: string;
  veg_type: "veg" | "egg" | "nonveg" | string;
  vegetarian?: boolean;
  vegan?: boolean;
  dietary_tags?: string[];
  jain_friendly: boolean;
  ingredients?: string[];
  spice_level: number;
  allergens: string[];
  allergen_warnings?: string[];
  cross_contamination_status?: "not_verified" | "verified";
  cross_contamination_note?: string;
  price: number;
  price_range?: string;
  prep_minutes: number;
  rating: number;
  available?: boolean;
  popularity?: number;
  bestseller?: boolean;
  serving_size?: string;
  customization_options?: string[];
  untrusted_test_data?: boolean;
}

export interface UserDoc {
  userId: string;
  tokenHash: string;
  name?: string;
  email?: string;
  passwordHash?: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number;
  address?: string;
  lat?: number;
  lng?: number;
  isEvalUser?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CartItem {
  dish: DishDoc;
  restaurant: RestaurantDoc;
  quantity: number;
}

export interface CartDoc {
  userId: string;
  items: CartItem[];
  updatedAt: Date;
}

export interface ConfirmationDoc {
  confirmationId: string;
  userId: string;
  total: number;
  itemCount: number;
  requiresExtraConfirmation: boolean;
  expiresAt: Date;
  used: boolean;
  usedAt?: Date;
  createdAt: Date;
}

export interface OrderDoc {
  id: string;
  userId: string;
  confirmationId: string;
  status: string;
  items: CartItem[];
  total: number;
  etaMinutes: number;
  createdAt: string;
  timeline: string[];
}

export interface TwiggyCollections {
  users: Collection<UserDoc>;
  restaurants: Collection<RestaurantDoc>;
  dishes: Collection<DishDoc>;
  carts: Collection<CartDoc>;
  confirmations: Collection<ConfirmationDoc>;
  orders: Collection<OrderDoc>;
}

const DEFAULT_DB_NAME = "twiggy";

type MongoCache = {
  client: MongoClient | null;
  db: Db | null;
  connectPromise: Promise<Db> | null;
  indexed: boolean;
};

const globalForMongo = globalThis as typeof globalThis & { __twiggyMongo?: MongoCache };
const cache: MongoCache =
  globalForMongo.__twiggyMongo ??
  (globalForMongo.__twiggyMongo = {
    client: null,
    db: null,
    connectPromise: null,
    indexed: false,
  });

export function isMongoConfigured(): boolean {
  return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim().length > 0);
}

export function getMongoDbName(): string {
  return (process.env.MONGODB_DB || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
}

export async function getMongoDb(): Promise<Db> {
  if (cache.db) return cache.db;

  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error("MONGODB_URI is not set. Add it to your .env file.");
  }

  if (!cache.connectPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 10_000,
    });
    cache.connectPromise = client
      .connect()
      .then((connected) => {
        cache.client = connected;
        cache.db = connected.db(getMongoDbName());
        return cache.db;
      })
      .catch((err) => {
        cache.connectPromise = null;
        throw err;
      });
  }

  return cache.connectPromise;
}

export async function getCollections(): Promise<TwiggyCollections> {
  const db = await getMongoDb();
  return {
    users: db.collection<UserDoc>("users"),
    restaurants: db.collection<RestaurantDoc>("restaurants"),
    dishes: db.collection<DishDoc>("dishes"),
    carts: db.collection<CartDoc>("carts"),
    confirmations: db.collection<ConfirmationDoc>("confirmations"),
    orders: db.collection<OrderDoc>("orders"),
  };
}

export async function ensureMongoIndexes(db?: Db): Promise<void> {
  if (cache.indexed && !db) return;
  const target = db ?? (await getMongoDb());

  const users = target.collection<UserDoc>("users");
  const restaurants = target.collection<RestaurantDoc>("restaurants");
  const dishes = target.collection<DishDoc>("dishes");
  const carts = target.collection<CartDoc>("carts");
  const confirmations = target.collection<ConfirmationDoc>("confirmations");
  const orders = target.collection<OrderDoc>("orders");

  await Promise.all([
    users.createIndex({ userId: 1 }, { unique: true, name: "uniq_userId" }),
    users.createIndex({ tokenHash: 1 }, { unique: true, name: "uniq_tokenHash" }),
    users.createIndex(
      { email: 1 },
      {
        unique: true,
        name: "uniq_email",
        partialFilterExpression: { email: { $type: "string" } },
      }
    ),

    restaurants.createIndex({ id: 1 }, { unique: true, name: "uniq_restaurant_id" }),
    restaurants.createIndex({ city: 1, is_open: 1 }, { name: "city_is_open" }),
    restaurants.createIndex({ location: "2dsphere" }, { name: "geo_location" }),

    dishes.createIndex({ id: 1 }, { unique: true, name: "uniq_dish_id" }),
    dishes.createIndex({ restaurant_id: 1 }, { name: "restaurant_id" }),
    dishes.createIndex(
      { veg_type: 1, jain_friendly: 1, price: 1 },
      { name: "diet_price" }
    ),
    dishes.createIndex({ allergens: 1 }, { name: "allergens" }),
    dishes.createIndex({ spice_level: 1 }, { name: "spice_level" }),

    carts.createIndex({ userId: 1 }, { unique: true, name: "uniq_cart_userId" }),

    confirmations.createIndex(
      { confirmationId: 1 },
      { unique: true, name: "uniq_confirmationId" }
    ),
    // Cleanup only; place_order still checks expiresAt > now and used: false atomically.
    confirmations.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "ttl_expiresAt" }
    ),

    orders.createIndex({ id: 1 }, { unique: true, name: "uniq_order_id" }),
    orders.createIndex({ userId: 1, createdAt: -1 }, { name: "user_orders" }),
  ]);

  if (!db) cache.indexed = true;
}

export async function closeMongo(): Promise<void> {
  if (cache.client) {
    await cache.client.close();
  }
  cache.client = null;
  cache.db = null;
  cache.connectPromise = null;
  cache.indexed = false;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}
