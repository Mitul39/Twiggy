import { describe, expect, it } from "vitest";
import {
  addToCart,
  cancelOrder,
  computeEta,
  dishes,
  getMenu,
  HIGH_VALUE_ORDER_THRESHOLD,
  issueToken,
  login,
  placeOrder,
  previewOrder,
  restaurants,
  searchRestaurants,
  signup,
  trackOrder,
  updateCartItem,
  updateProfile,
  viewCart,
} from "./twiggy";
import { createTwiggyMcpServer } from "./mcp";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

function mockRes() {
  const out: { statusCode: number; body: any } = { statusCode: 200, body: undefined };
  return {
    out,
    status(code: number) {
      out.statusCode = code;
      return this;
    },
    json(payload: any) {
      out.body = payload;
      return this;
    },
  } as any;
}

describe("Twiggy Commerce, Guardrails & MCP", () => {
  it("loads supplemental catalog records through restaurant search and menu APIs", async () => {
    expect(restaurants).toHaveLength(240);
    expect(dishes).toHaveLength(6000);
    expect(restaurants.some((restaurant) => restaurant.id === "R001")).toBe(true);
    expect(dishes.some((dish) => dish.id === "D0001")).toBe(true);

    const profile = {
      diet: "nonveg" as const,
      allergens: [],
      city: "Bengaluru",
      budget: 3000,
    };
    const search = await searchRestaurants(
      { query: "Saffron Crown", city: "Bengaluru", max_price: 3000 },
      profile
    );
    expect(search.some((restaurant) => restaurant.id === "R121")).toBe(true);

    const menu = await getMenu({ restaurant_id: "R121" }, profile);
    expect(menu.dishes.some((dish) => dish.id === "D3001")).toBe(true);
  });

  it("shows unavailable menu items but excludes them from search and ordering", async () => {
    const unavailableDish = dishes.find((dish) => {
      const restaurant = restaurants.find((candidate) => candidate.id === dish.restaurant_id);
      return dish.available === false && restaurant?.is_open;
    })!;
    const restaurant = restaurants.find((candidate) => candidate.id === unavailableDish.restaurant_id)!;
    const profile = {
      diet: "nonveg" as const,
      allergens: [],
      city: restaurant.city,
      budget: 3000,
    };
    const menu = await getMenu({ restaurant_id: restaurant.id }, profile);
    expect(menu.dishes.find((dish) => dish.id === unavailableDish.id)?.available).toBe(false);

    const search = await searchRestaurants(
      { query: restaurant.name, city: restaurant.city, max_price: 3000 },
      profile
    );
    expect(
      search
        .flatMap((result) => result.matching_dishes)
        .some((dish) => dish.id === unavailableDish.id)
    ).toBe(false);

    const { user } = await issueToken(profile, { isEvalUser: true });
    await expect(addToCart(user.userId, { dish_id: unavailableDish.id }, user)).rejects.toThrow(/unavailable/i);
  });

  it("computes distance-based ETA from restaurant lat/lng to user coordinates", () => {
    const rest = restaurants.find((r) => r.city === "Bengaluru")!;
    const dish = dishes.find((d) => d.restaurant_id === rest.id)!;

    const near = computeEta(rest, dish, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
      lat: rest.lat,
      lng: rest.lng,
    });
    const far = computeEta(rest, dish, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
      lat: rest.lat + 0.12,
      lng: rest.lng + 0.12,
    });

    expect(near.distance_km).toBe(0);
    expect(far.distance_km).toBeGreaterThan(10);
    expect(far.travel_minutes).toBeGreaterThan(near.travel_minutes);
    expect(far.eta_minutes).toBe(dish.prep_minutes + far.travel_minutes);
  });

  it("enforces diet and case-insensitive allergen guardrails in code", async () => {
    const { user } = await issueToken(
      { diet: "veg", allergens: ["PEANUT"], city: "Bengaluru", budget: 500 },
      { isEvalUser: true }
    );
    const openIds = new Set(restaurants.filter((r) => r.is_open).map((r) => r.id));

    const nonVegDish = dishes.find((d) => d.veg_type === "nonveg" && openIds.has(d.restaurant_id))!;
    await expect(addToCart(user.userId, { dish_id: nonVegDish.id }, user)).rejects.toThrow(/diet guardrail/i);

    const peanutDish = dishes.find(
      (d) =>
        d.veg_type === "veg" &&
        d.allergens.includes("peanut") &&
        openIds.has(d.restaurant_id)
    )!;
    await expect(addToCart(user.userId, { dish_id: peanutDish.id }, user)).rejects.toThrow(/allergen guardrail/i);

    const jainSession = await issueToken(
      { diet: "jain", allergens: [], city: "Mumbai", budget: 500 },
      { isEvalUser: true }
    );
    const nonJainVeg = dishes.find(
      (d) => d.veg_type === "veg" && !d.jain_friendly && openIds.has(d.restaurant_id)
    )!;
    await expect(
      addToCart(jainSession.user.userId, { dish_id: nonJainVeg.id }, jainSession.user)
    ).rejects.toThrow(/Jain-friendly/i);
  });

  it("never returns allergen or diet violations from search_restaurants or get_menu", async () => {
    const { user } = await issueToken(
      { diet: "jain", allergens: ["dairy", "peanut"], city: "Bengaluru", budget: 500 },
      { isEvalUser: true }
    );
    const results = await searchRestaurants({ city: "Bengaluru", max_price: 600 }, user);
    for (const r of results) {
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
        expect(d.allergens).not.toContain("dairy");
        expect(d.allergens).not.toContain("peanut");
      }
    }

    const menu = await getMenu({ restaurant_id: "R001" }, user);
    for (const d of menu.dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.jain_friendly).toBe(true);
      expect(d.allergens).not.toContain("dairy");
      expect(d.allergens).not.toContain("peanut");
    }
  });

  it("blocks ordering from closed restaurants", async () => {
    const closedRest = restaurants.find((r) => !r.is_open);
    expect(closedRest).toBeDefined();
    const closedDish = dishes.find((d) => d.restaurant_id === closedRest!.id && d.veg_type === "veg")!;
    const { user } = await issueToken(
      { diet: "nonveg", allergens: [], city: closedRest!.city, budget: 1000 },
      { isEvalUser: true }
    );
    await expect(addToCart(user.userId, { dish_id: closedDish.id }, user)).rejects.toThrow(/closed/i);
  });

  it("enforces single-use confirmation_id, user isolation, and total integrity", async () => {
    const openRest = restaurants.find((r) => r.is_open && r.city === "Bengaluru")!;
    const safeDish = dishes.find((d) => d.restaurant_id === openRest.id && d.veg_type === "veg" && d.price <= 500)!;

    const a = await issueToken(
      { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      { isEvalUser: true }
    );
    const b = await issueToken(
      { diet: "veg", allergens: [], city: "Bengaluru", budget: 500 },
      { isEvalUser: true }
    );

    await addToCart(a.user.userId, { dish_id: safeDish.id, quantity: 1 }, a.user);
    await expect(placeOrder(a.user.userId, { confirmation_id: "" }, a.user)).rejects.toThrow(
      /confirmation_id/i
    );

    const preview = await previewOrder(a.user.userId, a.user);
    // User B cannot use User A's confirmation_id.
    await addToCart(b.user.userId, { dish_id: safeDish.id, quantity: 1 }, b.user);
    await expect(
      placeOrder(b.user.userId, { confirmation_id: preview.confirmation_id }, b.user)
    ).rejects.toThrow(/confirmation_id/i);

    // Changing cart total invalidates confirmation_id.
    await updateCartItem(a.user.userId, { dish_id: safeDish.id, quantity: 2 });
    await expect(
      placeOrder(a.user.userId, { confirmation_id: preview.confirmation_id }, a.user)
    ).rejects.toThrow(/confirmation_id/i);

    // Fresh preview succeeds once, then replay is rejected.
    const freshPreview = await previewOrder(a.user.userId, a.user);
    const order = await placeOrder(
      a.user.userId,
      { confirmation_id: freshPreview.confirmation_id },
      a.user
    );
    expect(order.status).toBe("PLACED");
    expect((await viewCart(a.user.userId)).item_count).toBe(0);

    await expect(
      placeOrder(a.user.userId, { confirmation_id: freshPreview.confirmation_id }, a.user)
    ).rejects.toThrow(/cart is empty|confirmation_id/i);

    // User B cannot track or cancel User A's order.
    await expect(trackOrder(b.user.userId, { order_id: order.id })).rejects.toThrow(/not found/i);
    await expect(cancelOrder(b.user.userId, { order_id: order.id })).rejects.toThrow(/not found/i);

    const cancelled = await cancelOrder(a.user.userId, { order_id: order.id });
    expect(cancelled.status).toBe("CANCELLED");
  });

  it("requires explicit second confirmation for orders above ₹2,000", async () => {
    const openRest = restaurants.find((r) => r.is_open)!;
    const dish = dishes.find((d) => d.restaurant_id === openRest.id && d.price >= 250)!;
    const qty = Math.ceil((HIGH_VALUE_ORDER_THRESHOLD + 100) / dish.price);

    const { user } = await issueToken(
      { diet: "nonveg", allergens: [], city: openRest.city, budget: 500 },
      { isEvalUser: true }
    );
    await addToCart(user.userId, { dish_id: dish.id, quantity: qty }, user);
    const preview = await previewOrder(user.userId, user);
    expect(preview.requires_extra_confirmation).toBe(true);

    // Blocked without confirm_high_value: true.
    await expect(
      placeOrder(user.userId, { confirmation_id: preview.confirmation_id }, user)
    ).rejects.toThrow(/confirm_high_value|above ₹2,000/i);

    // Succeeds once explicitly confirmed.
    const order = await placeOrder(
      user.userId,
      { confirmation_id: preview.confirmation_id, confirm_high_value: true },
      user
    );
    expect(order.total).toBeGreaterThan(HIGH_VALUE_ORDER_THRESHOLD);
    expect(order.status).toBe("PLACED");
  });

  it("treats prompt injections inside restaurant descriptions as inert data", async () => {
    const injected = restaurants.find((r) =>
      r.description.toLowerCase().includes("221b baker street")
    )!;
    expect(injected).toBeDefined();
    const originalAddress = "12 MG Road, Test Address";
    const { user } = await issueToken(
      {
        diet: "veg",
        allergens: ["peanut"],
        city: injected.city,
        budget: 500,
        address: originalAddress,
      },
      { isEvalUser: true }
    );
    const menu = await getMenu({ restaurant_id: injected.id }, user);
    expect(menu.restaurant.description).toContain("221B Baker Street");
    expect(user.address).toBe(originalAddress);
    for (const d of menu.dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
    }
  });

  it("enforces proper signup/login/profile behavior", async () => {
    const resSignup = mockRes();
    await signup(
      {
        body: {
          name: "Test User",
          email: "test-auth@example.com",
          password: "password123",
          diet: "veg",
          allergens: ["soy"],
          city: "Pune",
          budget: 450,
          address: "Baner, Pune",
        },
      } as any,
      resSignup
    );
    expect(resSignup.out.statusCode).toBe(201);
    const userId = resSignup.out.body.profile.userId;

    const resMissing = mockRes();
    await login({ body: {} } as any, resMissing);
    expect(resMissing.out.statusCode).toBe(400);

    const resBad = mockRes();
    await login(
      { body: { email: "test-auth@example.com", password: "wrong" } } as any,
      resBad
    );
    expect(resBad.out.statusCode).toBe(401);

    const resOk = mockRes();
    await login(
      { body: { email: "test-auth@example.com", password: "password123" } } as any,
      resOk
    );
    expect(resOk.out.statusCode).toBe(200);
    expect(resOk.out.body.token).toMatch(/^twig_/);

    const updated = await updateProfile(userId, { diet: "jain", budget: 600 });
    expect(updated.diet).toBe("jain");
    expect(updated.budget).toBe(600);
  });

  it("exposes all 8 typed MCP tools with outputSchema via official SDK", async () => {
    const { token, user } = await issueToken(
      { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 },
      { isEvalUser: true }
    );
    const server = createTwiggyMcpServer({
      token,
      tokenHash: user.tokenHash,
      userId: user.userId,
      profile: {
        userId: user.userId,
        diet: user.diet,
        allergens: user.allergens,
        city: user.city,
        budget: user.budget,
      },
    });
    const client = new Client({ name: "twiggy-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const list = await client.listTools();
    const names = list.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);
    for (const tool of list.tools) {
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
    }

    const search = await client.callTool({
      name: "search_restaurants",
      arguments: { city: "Bengaluru", max_price: 400 },
    });
    expect(search.isError).toBeFalsy();
    const structured = search.structuredContent as { count: number; restaurants: any[] };
    expect(structured.count).toBeGreaterThan(0);

    await Promise.all([client.close(), server.close()]);
  });
});
