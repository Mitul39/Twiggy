import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronRight,
  Clock3,
  Loader2,
  LogOut,
  MapPin,
  Mic,
  MicOff,
  Minus,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Utensils,
  X,
} from "lucide-react";
import { toast } from "sonner";

type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

type Profile = {
  userId?: string;
  name?: string;
  email?: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address?: string;
};

type Preferences = {
  order_count: number;
  favorite_restaurants: { id: string; name: string; count: number }[];
  usual_dishes: { id: string; name: string; restaurantName: string; count: number }[];
};

type CartItem = { dish: any; restaurant: any; quantity: number };
type Cart = {
  items: CartItem[];
  total: number;
  subtotal: number;
  delivery_fee: number;
  payable_total: number;
  item_count: number;
  requires_extra_confirmation: boolean;
};

type ConfirmationPreview = {
  confirmation_id: string;
  expires_in_seconds: number;
  estimated_delivery_minutes: number;
  requires_extra_confirmation: boolean;
  warning?: string;
};

type ToolTrace = {
  tool: string;
  ok?: boolean;
  durationMs?: number;
  summary?: string;
  pending?: boolean;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  trace?: ToolTrace[];
  time: string;
  error?: boolean;
};

type TrackedOrder = {
  id: string;
  status: string;
  total: number;
  etaMinutes: number;
  estimated_delivery_minutes?: number;
  timeline: string[];
  items: CartItem[];
};

const EMPTY_CART: Cart = {
  items: [],
  total: 0,
  subtotal: 0,
  delivery_fee: 0,
  payable_total: 0,
  item_count: 0,
  requires_extra_confirmation: false,
};

const ALLERGEN_OPTIONS = ["peanut", "dairy", "gluten", "shellfish", "soy", "egg", "tree_nut"];
const CITY_OPTIONS = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const ORDER_STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const TOKEN_KEY = "twiggy_genie_token";

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDiet(diet: Diet) {
  if (diet === "veg") return "Vegetarian";
  if (diet === "jain") return "Jain";
  if (diet === "eggetarian") return "Eggetarian";
  return "Non-veg";
}

function parseSseChunk(
  buffer: string,
  onEvent: (event: string, data: any) => void
): string {
  const blocks = buffer.split("\n\n");
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) continue;
    try {
      onEvent(event, JSON.parse(dataLines.join("\n")));
    } catch {
      // Ignore malformed partial JSON frame.
    }
  }
  return rest;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("*") && part.endsWith("*")) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

function renderAssistantMarkdown(text: string): ReactNode[] {
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    blocks.push(
      <p key={`paragraph-${blocks.length}`}>
        {paragraph.map((line, index) => (
          <Fragment key={index}>
            {index > 0 && <br />}
            {renderInlineMarkdown(line)}
          </Fragment>
        ))}
      </p>
    );
    paragraph = [];
  };

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`list-${blocks.length}`}>
        {listItems.map((item, index) => (
          <li key={index}>{renderInlineMarkdown(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^\s*#{1,6}\s+(.+)$/);
    if (heading) {
      flushList();
      flushParagraph();
      blocks.push(
        <h3 key={`heading-${blocks.length}`}>{renderInlineMarkdown(heading[1])}</h3>
      );
      continue;
    }

    const listItem = line.match(/^\s*[-*]\s+(.+)$/);
    if (listItem) {
      flushParagraph();
      listItems.push(listItem[1]);
    } else if (line.trim() === "") {
      flushList();
      flushParagraph();
    } else {
      flushList();
      paragraph.push(line);
    }
  }

  flushList();
  flushParagraph();
  return blocks;
}

export default function Home() {
  const [token, setToken] = useState<string>(() => localStorage.getItem(TOKEN_KEY) || "");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [confirmation, setConfirmation] = useState<ConfirmationPreview | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [activeOrder, setActiveOrder] = useState<TrackedOrder | null>(null);
  const [orders, setOrders] = useState<TrackedOrder[]>([]);
  const [geminiReady, setGeminiReady] = useState<boolean | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hi, I’m Genie. Tell me what you’re craving in English or Hinglish—I’ll search safe dishes, build your cart, and always ask before placing an order.",
      time: nowLabel(),
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [listening, setListening] = useState(false);

  // Auth / Profile modal state
  const [authModal, setAuthModal] = useState<null | "auth" | "profile">(null);
  const [authTab, setAuthTab] = useState<"login" | "signup">("signup");
  const [authForm, setAuthForm] = useState<{
    name: string;
    email: string;
    password: string;
    address: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget: number;
  }>({
    name: "",
    email: "",
    password: "",
    address: "Indiranagar, Bengaluru",
    city: "Bengaluru",
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  });
  const [authBusy, setAuthBusy] = useState(false);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const orderStreamAbortRef = useRef<AbortController | null>(null);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const updateAutoScroll = () => {
      const chatEnd = chatEndRef.current;
      if (!chatEnd) return;

      const { bottom } = chatEnd.getBoundingClientRect();
      const threshold = 140;
      shouldAutoScrollRef.current =
        bottom >= -threshold && bottom <= window.innerHeight + threshold;
    };

    window.addEventListener("scroll", updateAutoScroll, { passive: true });
    return () => window.removeEventListener("scroll", updateAutoScroll);
  }, []);

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    chatEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
  }, [messages, busy]);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => setGeminiReady(Boolean(d.gemini_configured)))
      .catch(() => setGeminiReady(false));
  }, []);

  async function apiCall(tool: string, body: Record<string, unknown> = {}, tok = token) {
    const res = await fetch("/api/twiggy", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok}`,
      },
      body: JSON.stringify({ tool, ...body }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) {
      throw new Error(json.error || `Tool ${tool} failed`);
    }
    return json.data;
  }

  async function hydrateSession(tok: string) {
    const profRes = await fetch("/api/profile", {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (!profRes.ok) {
      throw new Error("Invalid session");
    }
    const profJson = await profRes.json();
    setToken(tok);
    localStorage.setItem(TOKEN_KEY, tok);
    setProfile(profJson.profile);
    setPreferences(profJson.preferences ?? null);
    setAuthForm((f) => ({
      ...f,
      name: profJson.profile.name || "",
      email: profJson.profile.email || "",
      address: profJson.profile.address || "",
      city: profJson.profile.city || "Bengaluru",
      diet: profJson.profile.diet || "veg",
      allergens: profJson.profile.allergens || [],
      budget: profJson.profile.budget || 500,
    }));

    const [cartData, orderRes] = await Promise.all([
      apiCall("view_cart", {}, tok),
      fetch("/api/orders", { headers: { Authorization: `Bearer ${tok}` } }).then((r) => r.json()),
    ]);
    setCart(cartData);
    const list: TrackedOrder[] = orderRes.orders ?? [];
    setOrders(list);
    const ongoing = list.find((o) => !["DELIVERED", "CANCELLED"].includes(o.status));
    if (ongoing) {
      setActiveOrder(ongoing);
      startOrderStream(ongoing.id, tok);
    }
  }

  async function createGuestSession() {
    const res = await fetch("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      }),
    });
    const data = await res.json();
    await hydrateSession(data.token);
  }

  useEffect(() => {
    let active = true;
    (async () => {
      if (token) {
        try {
          await hydrateSession(token);
          return;
        } catch {
          if (active) localStorage.removeItem(TOKEN_KEY);
        }
      }
      if (active) {
        try {
          await createGuestSession();
        } catch {
          toast.error("Could not connect to Twiggy backend.");
        }
      }
    })();
    return () => {
      active = false;
      orderStreamAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function startOrderStream(orderId: string, tok = token) {
    orderStreamAbortRef.current?.abort();
    const controller = new AbortController();
    orderStreamAbortRef.current = controller;

    (async () => {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/stream`, {
          headers: { Authorization: `Bearer ${tok}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = parseSseChunk(buffer, (_event, payload) => {
            if (payload && payload.id) {
              setActiveOrder(payload);
              setOrders((prev) =>
                prev.some((o) => o.id === payload.id)
                  ? prev.map((o) => (o.id === payload.id ? payload : o))
                  : [payload, ...prev]
              );
            }
          });
        }
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          // Stream ended or network hiccup; ignore silently.
        }
      }
    })();
  }

  async function send(text = input) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    if (!token) {
      toast.error("Connecting session—please try again in a second.");
      return;
    }

    setInput("");
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: trimmed,
      time: nowLabel(),
    };
    const assistantId = `a_${Date.now()}`;
    const historyPayload = messages
      .filter((m) => m.id !== "welcome" && !m.error)
      .slice(-14)
      .map((m) => ({ role: m.role, content: m.text }));

    setMessages((m) => [
      ...m,
      userMsg,
      { id: assistantId, role: "assistant", text: "", trace: [], time: nowLabel() },
    ]);
    setBusy(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message: trimmed,
          history: historyPayload,
          activeConfirmation: confirmation
            ? {
                confirmation_id: confirmation.confirmation_id,
                total: cart.total,
                requires_extra_confirmation: confirmation.requires_extra_confirmation,
              }
            : null,
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`Chat failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = parseSseChunk(buffer, (event, payload) => {
          if (event === "tool_start") {
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantId
                  ? {
                      ...msg,
                      trace: [...(msg.trace ?? []), { tool: payload.tool, pending: true }],
                    }
                  : msg
              )
            );
          } else if (event === "tool_end") {
            setMessages((prev) =>
              prev.map((msg) => {
                if (msg.id !== assistantId) return msg;
                const nextTrace = [...(msg.trace ?? [])];
                const idx = nextTrace.findIndex((t) => t.pending && t.tool === payload.tool);
                const doneItem: ToolTrace = {
                  tool: payload.tool,
                  ok: payload.ok,
                  durationMs: payload.durationMs,
                  summary: payload.summary,
                  pending: false,
                };
                if (idx >= 0) nextTrace[idx] = doneItem;
                else nextTrace.push(doneItem);
                return { ...msg, trace: nextTrace };
              })
            );
          } else if (event === "delta") {
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantId
                  ? { ...msg, text: msg.text + (payload.text || "") }
                  : msg
              )
            );
          } else if (event === "cart") {
            setCart(payload);
            setHighValueAck(false);
          } else if (event === "confirmation") {
            setConfirmation(payload);
            setHighValueAck(false);
          } else if (event === "order") {
            setActiveOrder(payload);
            setOrders((prev) => [payload, ...prev.filter((o) => o.id !== payload.id)]);
            startOrderStream(payload.id);
            toast.success(`Order ${payload.id} placed!`);
            fetch("/api/profile", { headers: { Authorization: `Bearer ${token}` } })
              .then((r) => r.json())
              .then((d) => d.preferences && setPreferences(d.preferences))
              .catch(() => {});
          } else if (event === "error") {
            const msgText = payload?.message || "Genie hit an error.";
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantId ? { ...msg, text: msgText, error: true } : msg
              )
            );
            toast.error(msgText);
          }
        });
      }
    } catch (err: any) {
      const msgText = err?.message || "Could not reach Genie right now.";
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === assistantId ? { ...msg, text: msgText, error: true } : msg
        )
      );
      toast.error(msgText);
    } finally {
      setBusy(false);
    }
  }

  async function updateQty(dishId: string, quantity: number) {
    if (!token || cartBusy) return;
    setCartBusy(true);
    try {
      const next = await apiCall("update_cart_item", { dish_id: dishId, quantity });
      setCart(next);
      setConfirmation(null);
      setHighValueAck(false);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCartBusy(false);
    }
  }

  async function handlePreviewOrder() {
    if (!token || cartBusy) return;
    setCartBusy(true);
    try {
      const prev = await apiCall("preview_order");
      setConfirmation({
        confirmation_id: prev.confirmation_id,
        expires_in_seconds: prev.expires_in_seconds,
        estimated_delivery_minutes: prev.estimated_delivery_minutes,
        requires_extra_confirmation: Boolean(prev.requires_extra_confirmation),
        warning: prev.warning,
      });
      setCart(prev.cart);
      setHighValueAck(false);
      toast.info(
        prev.requires_extra_confirmation
          ? "High-value order (>₹2,000): confirm again to place."
          : "Order preview ready—confirm to place your order."
      );
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCartBusy(false);
    }
  }

  async function handlePlaceOrder() {
    if (!token || !confirmation || cartBusy) return;
    if (confirmation.requires_extra_confirmation && !highValueAck) {
      toast.error("Please tick the extra confirmation box for orders above ₹2,000.");
      return;
    }
    setCartBusy(true);
    try {
      const order = await apiCall("place_order", {
        confirmation_id: confirmation.confirmation_id,
        confirm_high_value: confirmation.requires_extra_confirmation ? highValueAck : false,
      });
      setConfirmation(null);
      setHighValueAck(false);
      setCart(EMPTY_CART);
      setActiveOrder(order);
      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      startOrderStream(order.id);
      setMessages((m) => [
        ...m,
        {
          id: `ord_${Date.now()}`,
          role: "assistant",
          text: `Confirmed! Order ${order.id} is placed (₹${order.total} + ₹25 delivery, ETA ~${order.etaMinutes} min). Live tracking is active on the right.`,
          trace: [{ tool: "place_order", ok: true, summary: `Placed ${order.id}` }],
          time: nowLabel(),
        },
      ]);
      toast.success(`Order ${order.id} placed safely!`);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCartBusy(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    if (!token) return;
    try {
      const cancelled = await apiCall("cancel_order", { order_id: orderId });
      setActiveOrder(cancelled);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? cancelled : o)));
      toast.success(`Order ${orderId} cancelled.`);
    } catch (err: any) {
      toast.error(err.message);
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    try {
      if (authModal === "profile") {
        const res = await fetch("/api/profile", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            name: authForm.name,
            address: authForm.address,
            city: authForm.city,
            diet: authForm.diet,
            allergens: authForm.allergens,
            budget: Number(authForm.budget),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not update profile");
        setProfile(data.profile);
        setConfirmation(null);
        setAuthModal(null);
        toast.success("Profile & guardrails updated!");
      } else {
        const endpoint = authTab === "signup" ? "/api/auth/signup" : "/api/auth/login";
        const body =
          authTab === "signup"
            ? {
                name: authForm.name,
                email: authForm.email,
                password: authForm.password,
                address: authForm.address,
                city: authForm.city,
                diet: authForm.diet,
                allergens: authForm.allergens,
                budget: Number(authForm.budget),
              }
            : { email: authForm.email, password: authForm.password };
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Authentication failed");
        await hydrateSession(data.token);
        setConfirmation(null);
        setAuthModal(null);
        setMessages([
          {
            id: `welcome_${Date.now()}`,
            role: "assistant",
            text: `Welcome${data.profile.name ? `, ${data.profile.name}` : ""}! Your ${formatDiet(
              data.profile.diet
            )} profile in ${data.profile.city} is active. What would you like to order?`,
            time: nowLabel(),
          },
        ]);
        toast.success(authTab === "signup" ? "Account created!" : "Signed in!");
      }
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    localStorage.removeItem(TOKEN_KEY);
    orderStreamAbortRef.current?.abort();
    setToken("");
    setProfile(null);
    setPreferences(null);
    setCart(EMPTY_CART);
    setConfirmation(null);
    setActiveOrder(null);
    setOrders([]);
    createGuestSession();
    setAuthModal(null);
    toast.info("Signed out — switched to a fresh guest session.");
  }

  function toggleAllergen(allergen: string) {
    setAuthForm((f) => ({
      ...f,
      allergens: f.allergens.includes(allergen)
        ? f.allergens.filter((a) => a !== allergen)
        : [...f.allergens, allergen],
    }));
  }

  function toggleVoice() {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      toast.error("Voice input isn't supported in this browser (try Chrome or Edge).");
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.onresult = (e: any) => {
      const transcript = e.results?.[0]?.[0]?.transcript || "";
      if (transcript) {
        setInput(transcript);
        void send(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  const suggestions = useMemo(() => {
    const base = [
      "Spicy dish under ₹300 in 30 min",
      "Something nice",
      "Order something Hinglish mein: light tasty dinner",
    ];
    if (preferences?.usual_dishes?.[0]) {
      const usual = preferences.usual_dishes[0];
      return [`My usual: ${usual.name} from ${usual.restaurantName}`, ...base.slice(0, 2)];
    }
    return base;
  }, [preferences]);

  const activeStepIdx = activeOrder ? ORDER_STEPS.indexOf(activeOrder.status) : -1;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={18} />
          </div>
          <div>
            <strong>Twiggy</strong>
            <span>GENIE</span>
          </div>
        </div>
        <button
          className="header-context profile-trigger"
          onClick={() => setAuthModal("profile")}
          title="Edit diet, allergens, address, and budget"
        >
          <MapPin size={15} /> {profile?.city ?? "Bengaluru"} <ChevronRight size={14} />
          <span>
            {profile ? formatDiet(profile.diet) : "Vegetarian"} ·{" "}
            {profile?.allergens?.length
              ? `No ${profile.allergens.join(", ")}`
              : "No allergens"}{" "}
            · ₹{profile?.budget ?? 500}
          </span>
        </button>
        <div className="topbar-actions">
          <button
            className="auth-btn"
            onClick={() => {
              setAuthTab("login");
              setAuthModal("auth");
            }}
          >
            <User size={14} />
            {profile?.email ? profile.name || profile.email.split("@")[0] : "Sign in"}
          </button>
          <div className="status-pill">
            <span className="live-dot" /> MCP live
          </div>
        </div>
      </header>

      <main className="workspace">
        <section className="chat-pane">
          <div className="eyebrow">YOUR PERSONAL FOOD AGENT</div>
          <h1>
            What are we
            <br />
            <em>craving today?</em>
          </h1>
          <p className="lede">
            Genie uses Gemini over Twiggy’s MCP tools—enforcing your diet, allergens, ETA, and
            confirmations in code.
          </p>

          {geminiReady === false && (
            <div className="env-banner">
              <AlertTriangle size={15} />
              <span>
                Add <code>GEMINI_API_KEY</code> to <code>.env</code> and restart the server to
                enable live Gemini chat. Cart &amp; MCP tools work right now.
              </span>
            </div>
          )}

          <div className="suggestions">
            {suggestions.map((s) => (
              <button key={s} onClick={() => send(s)}>
                {s}
                <ChevronRight size={14} />
              </button>
            ))}
          </div>

          <div className="conversation">
            {messages.map((m) => (
              <div className={`message-row ${m.role}`} key={m.id}>
                <div className="avatar">
                  {m.role === "assistant" ? (
                    <Bot size={17} />
                  ) : (
                    (profile?.name?.[0] || "U").toUpperCase()
                  )}
                </div>
                <div className={`bubble ${m.error ? "bubble-error" : ""}`}>
                  <div className="bubble-text">
                    {m.role === "assistant" ? (
                      renderAssistantMarkdown(m.text || (busy ? "Thinking…" : ""))
                    ) : (
                      m.text
                    )}
                  </div>
                  {m.trace && m.trace.length > 0 && (
                    <div className="trace">
                      {m.trace.map((t, idx) => (
                        <span
                          key={`${t.tool}_${idx}`}
                          className={
                            t.pending
                              ? "trace-pending"
                              : t.ok
                                ? "trace-ok"
                                : "trace-err"
                          }
                          title={t.summary || ""}
                        >
                          {t.pending ? (
                            <Loader2 size={11} className="spin" />
                          ) : t.ok ? (
                            <Check size={11} />
                          ) : (
                            <X size={11} />
                          )}
                          {t.tool.replaceAll("_", " ")}
                          {typeof t.durationMs === "number" ? ` · ${t.durationMs}ms` : ""}
                        </span>
                      ))}
                    </div>
                  )}
                  <small>{m.time}</small>
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          <div className="composer">
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder="Ask in English or Hinglish — e.g. 'spicy paneer under ₹300' or 'make it two'…"
            />
            <button
              className={`mic ${listening ? "mic-active" : ""}`}
              onClick={toggleVoice}
              title={listening ? "Stop listening" : "Voice order (en-IN)"}
            >
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
            </button>
            <button className="send" onClick={() => send()} disabled={busy}>
              {busy ? <Loader2 size={15} className="spin" /> : "Send"}
              {!busy && <ChevronRight size={16} />}
            </button>
          </div>
          <div className="privacy">
            <ShieldCheck size={14} /> Diet, allergen, closed-restaurant, &gt;₹2,000, and
            confirmation-id rules are enforced in code.
          </div>
        </section>

        <aside className="cart-pane">
          <div className="cart-head">
            <div>
              <div className="eyebrow">LIVE CART</div>
              <h2>Your order</h2>
            </div>
            <span className="cart-count">{cart.item_count}</span>
          </div>

          {cart.items.length > 0 ? (
            <>
              <div className="restaurant-card">
                <div className="restaurant-icon">
                  <Utensils size={17} />
                </div>
                <div>
                  <strong>{cart.items[0].restaurant.name}</strong>
                  <span>
                    ★ {cart.items[0].restaurant.rating} ·{" "}
                    {cart.items[0].restaurant.cuisine}
                  </span>
                </div>
                <span className={cart.items[0].restaurant.is_open ? "open" : "closed"}>
                  {cart.items[0].restaurant.is_open ? "OPEN" : "CLOSED"}
                </span>
              </div>

              <div className="cart-items">
                {cart.items.map((it) => (
                  <div className="cart-item" key={it.dish.id}>
                    <div className="dish-art">
                      {it.dish.name.toLowerCase().includes("dosa")
                        ? "🥞"
                        : it.dish.name.toLowerCase().includes("biryani")
                          ? "🍚"
                          : "🍛"}
                    </div>
                    <div className="dish-copy">
                      <strong>{it.dish.name}</strong>
                      <span>
                        {it.dish.veg_type === "veg"
                          ? it.dish.jain_friendly
                            ? "Jain · Veg"
                            : "Veg"
                          : it.dish.veg_type === "egg"
                            ? "Egg"
                            : "Non-veg"}{" "}
                        · Spice {it.dish.spice_level}/5
                      </span>
                      <div className="qty">
                        <button
                          disabled={cartBusy}
                          onClick={() => updateQty(it.dish.id, it.quantity - 1)}
                        >
                          <Minus size={12} />
                        </button>
                        <b>{it.quantity}</b>
                        <button
                          disabled={cartBusy}
                          onClick={() => updateQty(it.dish.id, it.quantity + 1)}
                        >
                          <Plus size={12} />
                        </button>
                        <button
                          className="trash"
                          disabled={cartBusy}
                          onClick={() => updateQty(it.dish.id, 0)}
                          title="Remove"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <strong className="price">₹{it.dish.price * it.quantity}</strong>
                  </div>
                ))}
              </div>

              <div className="safety-box">
                <ShieldCheck size={18} />
                <div>
                  <strong>Safety check passed</strong>
                  <span>
                    {profile ? formatDiet(profile.diet) : "Veg"} ·{" "}
                    {profile?.allergens?.length
                      ? `No ${profile.allergens.join(", ")}`
                      : "No allergen conflicts"}
                  </span>
                </div>
              </div>

              <div className="totals">
                <div>
                  <span>Subtotal</span>
                  <b>₹{cart.subtotal}</b>
                </div>
                <div>
                  <span>Delivery fee</span>
                  <b>₹{cart.delivery_fee}</b>
                </div>
                <div className="grand">
                  <span>Total</span>
                  <b>₹{cart.payable_total}</b>
                </div>
              </div>

              {confirmation ? (
                <div className="confirm-panel">
                  <div className="confirm-id">
                    Preview ID: <code>{confirmation.confirmation_id.slice(0, 14)}…</code> · ETA ~
                    {confirmation.estimated_delivery_minutes} min
                  </div>
                  {confirmation.requires_extra_confirmation && (
                    <label className="high-value-box">
                      <input
                        type="checkbox"
                        checked={highValueAck}
                        onChange={(e) => setHighValueAck(e.target.checked)}
                      />
                      <span>
                        I explicitly confirm this high-value order of ₹{cart.subtotal} (above
                        ₹2,000).
                      </span>
                    </label>
                  )}
                  <button
                    className="place"
                    disabled={cartBusy}
                    onClick={handlePlaceOrder}
                  >
                    {cartBusy ? (
                      <Loader2 size={15} className="spin" />
                    ) : (
                      <>
                        Confirm &amp; place order <Check size={16} />
                      </>
                    )}
                  </button>
                </div>
              ) : (
                <button className="place" disabled={cartBusy} onClick={handlePreviewOrder}>
                  {cartBusy ? (
                    <Loader2 size={15} className="spin" />
                  ) : (
                    <>
                      Preview order <ChevronRight size={17} />
                    </>
                  )}
                </button>
              )}
              <p className="confirm-note">
                <Clock3 size={13} /> Genie always previews before placing your order
              </p>
            </>
          ) : (
            <div className="empty">
              <Utensils size={30} />
              <p>Your cart is empty</p>
              <small>Ask Genie for a safe meal in {profile?.city ?? "your city"}</small>
            </div>
          )}

          {activeOrder && (
            <div className="tracker-card">
              <div className="tracker-head">
                <div>
                  <div className="eyebrow">LIVE TRACKING (SSE)</div>
                  <strong>{activeOrder.id}</strong>
                </div>
                <span className={`order-badge status-${activeOrder.status.toLowerCase()}`}>
                  {activeOrder.status.replaceAll("_", " ")}
                </span>
              </div>
              {activeOrder.status === "CANCELLED" ? (
                <p className="tracker-note">This order was cancelled.</p>
              ) : (
                <div className="tracker-steps">
                  {ORDER_STEPS.map((st, idx) => (
                    <div
                      key={st}
                      className={`tracker-step ${idx <= activeStepIdx ? "done" : ""}`}
                    >
                      <span className="step-dot" />
                      <span>{st.replaceAll("_", " ")}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="tracker-foot">
                <span>
                  {activeOrder.status === "DELIVERED"
                    ? "Delivered!"
                    : activeOrder.status === "CANCELLED"
                      ? "Refunded"
                      : `ETA ~${activeOrder.estimated_delivery_minutes ?? activeOrder.etaMinutes} min`}
                </span>
                {!["OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"].includes(
                  activeOrder.status
                ) && (
                  <button
                    className="cancel-btn"
                    onClick={() => handleCancelOrder(activeOrder.id)}
                  >
                    Cancel order
                  </button>
                )}
              </div>
            </div>
          )}

          {orders.length > 0 && (
            <div className="history-box">
              <div className="eyebrow">PAST ORDERS ({orders.length})</div>
              {orders.slice(0, 3).map((o) => (
                <button
                  key={o.id}
                  className="history-row"
                  onClick={() => {
                    setActiveOrder(o);
                    startOrderStream(o.id);
                  }}
                >
                  <span>
                    <strong>{o.id}</strong> · ₹{o.total}
                  </span>
                  <small>{o.status.replaceAll("_", " ")}</small>
                </button>
              ))}
            </div>
          )}

          <div className="powered">
            <span>POWERED BY</span>
            <strong>TWIGGY MCP</strong>
            <small>Streamable HTTP · Works in Claude, Cursor &amp; MCP Inspector</small>
          </div>
        </aside>
      </main>

      {authModal && (
        <div className="modal-backdrop" onClick={() => setAuthModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {authModal === "profile"
                  ? "Your Profile & Guardrails"
                  : authTab === "signup"
                    ? "Create Twiggy Account"
                    : "Sign in to Twiggy"}
              </h3>
              <button className="icon-close" onClick={() => setAuthModal(null)}>
                <X size={18} />
              </button>
            </div>

            {authModal === "auth" && (
              <div className="auth-tabs">
                <button
                  className={authTab === "login" ? "active" : ""}
                  onClick={() => setAuthTab("login")}
                >
                  Log in
                </button>
                <button
                  className={authTab === "signup" ? "active" : ""}
                  onClick={() => setAuthTab("signup")}
                >
                  Sign up
                </button>
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="auth-form">
              {(authModal === "profile" || authTab === "signup") && (
                <label>
                  Name
                  <input
                    value={authForm.name}
                    onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                    placeholder="Your name"
                  />
                </label>
              )}

              {authModal === "auth" && (
                <>
                  <label>
                    Email
                    <input
                      type="email"
                      required
                      value={authForm.email}
                      onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                      placeholder="you@example.com"
                    />
                  </label>
                  <label>
                    Password
                    <input
                      type="password"
                      required
                      minLength={authTab === "signup" ? 6 : 1}
                      value={authForm.password}
                      onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                      placeholder="••••••••"
                    />
                  </label>
                </>
              )}

              {(authModal === "profile" || authTab === "signup") && (
                <>
                  <div className="form-row">
                    <label>
                      City
                      <select
                        value={authForm.city}
                        onChange={(e) => setAuthForm({ ...authForm, city: e.target.value })}
                      >
                        {CITY_OPTIONS.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Diet
                      <select
                        value={authForm.diet}
                        onChange={(e) =>
                          setAuthForm({ ...authForm, diet: e.target.value as Diet })
                        }
                      >
                        <option value="veg">Vegetarian</option>
                        <option value="jain">Jain</option>
                        <option value="eggetarian">Eggetarian</option>
                        <option value="nonveg">Non-veg</option>
                      </select>
                    </label>
                  </div>
                  <div className="form-row">
                    <label>
                      Default budget (₹)
                      <input
                        type="number"
                        min={50}
                        value={authForm.budget}
                        onChange={(e) =>
                          setAuthForm({ ...authForm, budget: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      Address
                      <input
                        value={authForm.address}
                        onChange={(e) => setAuthForm({ ...authForm, address: e.target.value })}
                        placeholder="Delivery address"
                      />
                    </label>
                  </div>
                  <label>
                    Allergens (blocked in code)
                    <div className="chip-row">
                      {ALLERGEN_OPTIONS.map((al) => (
                        <button
                          type="button"
                          key={al}
                          className={`chip ${authForm.allergens.includes(al) ? "chip-on" : ""}`}
                          onClick={() => toggleAllergen(al)}
                        >
                          {al}
                        </button>
                      ))}
                    </div>
                  </label>
                </>
              )}

              <div className="modal-actions">
                <button type="submit" className="place" disabled={authBusy}>
                  {authBusy
                    ? "Saving…"
                    : authModal === "profile"
                      ? "Save profile"
                      : authTab === "signup"
                        ? "Create account"
                        : "Log in"}
                </button>
                {authModal === "profile" && (
                  <button type="button" className="logout-btn" onClick={handleLogout}>
                    <LogOut size={14} /> Reset session
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
