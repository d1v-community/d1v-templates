import {
	env,
	getPaymentCancelUrl,
	getPaymentSuccessUrl,
	hasPaymentHubConfig,
} from "~/utils/env.server";

export type PaymentHubPriceType = "one_time" | "recurring";

export interface PaymentHubProductPrice {
	id?: string;
	amount: string;
	currency: string;
	type?: PaymentHubPriceType;
	interval?: string | null;
}

export interface PaymentHubProduct {
	id: string;
	ownerUserId?: string | null;
	userId?: string | null;
	name: string;
	description?: string | null;
	active?: boolean;
	price?: PaymentHubProductPrice | null;
	prices?: PaymentHubProductPrice[];
	createdAt?: string;
	updatedAt?: string;
}

export interface PaymentHubTransaction {
	id: string;
	productId?: string | null;
	userId?: string | null;
	priceId?: string | null;
	amount?: string | number | null;
	currency?: string | null;
	status?: string | null;
	customerEmail?: string | null;
	customerName?: string | null;
	/**
	 * `false` for a Stripe test-mode payment (no real money moved). The hub
	 * returns these to a live token when the payer is the product owner or an
	 * allow-listed tester, and always for a `hub_test_` token.
	 */
	livemode?: boolean;
	/** `api`, `api_test`, `owner_sandbox` or `dashboard_test`. */
	source?: string | null;
	product?: {
		id?: string | null;
		name?: string | null;
		description?: string | null;
	};
	price?: {
		id?: string | null;
		amount?: string | number | null;
		currency?: string | null;
		interval?: string | null;
	};
	createdAt?: string;
	[key: string]: unknown;
}

export interface PaymentHubWebhook {
	id: string;
	url: string;
	events: string[];
	secret?: string | null;
	isActive?: boolean;
	userId?: string | null;
	lastTriggeredAt?: string | null;
	createdAt?: string;
	updatedAt?: string;
}

export interface PaymentHubDashboardMetrics {
	revenue?: number;
	transactions?: number;
	customers?: number;
	conversionRate?: number;
	[key: string]: unknown;
}

export interface PaymentHubRevenuePoint {
	date: string;
	amount: number;
	[key: string]: unknown;
}

export interface PaymentHubPaymentLinkMetadata {
	userId?: string;
	productId?: string;
	createdAt?: string;
	[key: string]: unknown;
}

export interface PaymentHubPaymentLinkResponse {
	url: string;
	id?: string;
	active?: boolean;
	/** `false` when the hub routed this checkout to Stripe test mode. */
	livemode?: boolean;
	source?: string | null;
	metadata?: PaymentHubPaymentLinkMetadata;
	product?: {
		id: string;
		name: string;
		description?: string | null;
	};
	price?: {
		amount: string;
		currency: string;
		interval?: string | null;
	};
}

export interface CreatePaymentHubPaymentLinkInput {
	productId: string;
	userId: string;
	/**
	 * The signed-in user's verified email. The hub uses it to route the
	 * product owner's own purchases to Stripe test mode, so never pass an
	 * email the customer typed into a form.
	 */
	customerEmail?: string | null;
	buyerEmail?: string | null;
	successUrl?: string | null;
	cancelUrl?: string | null;
	requireBuyerEmail?: boolean;
	requireBuyerName?: boolean;
}

export class PaymentHubConfigError extends Error {
	constructor(message = "Payment Hub is not configured.") {
		super(message);
		this.name = "PaymentHubConfigError";
	}
}

export class PaymentHubApiError extends Error {
	status: number;
	details: unknown;

	constructor(message: string, status = 500, details: unknown = null) {
		super(message);
		this.name = "PaymentHubApiError";
		this.status = status;
		this.details = details;
	}
}

function assertPaymentHubConfig() {
	if (!hasPaymentHubConfig()) {
		throw new PaymentHubConfigError(
			"Missing PAY_BASE_URL or PAY_API_TOKEN environment variable.",
		);
	}
}

function getAuthHeaders(): HeadersInit {
	assertPaymentHubConfig();

	return {
		Authorization: `Bearer ${env.PAY_API_TOKEN}`,
		"Content-Type": "application/json",
		Accept: "application/json",
	};
}

function buildPaymentHubUrl(path: string, query?: URLSearchParams): string {
	const normalizedBase = env.PAY_BASE_URL.replace(/\/+$/, "");
	const normalizedPath = path.startsWith("/") ? path : `/${path}`;
	const url = new URL(`${normalizedBase}${normalizedPath}`);

	if (query) {
		url.search = query.toString();
	}

	return url.toString();
}

async function parseJsonSafely(response: Response): Promise<unknown> {
	const text = await response.text();

	if (!text) return null;

	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}

async function paymentHubRequest<T>(
	path: string,
	init?: RequestInit,
	query?: URLSearchParams,
): Promise<T> {
	const response = await fetch(buildPaymentHubUrl(path, query), {
		...init,
		headers: {
			...getAuthHeaders(),
			...(init?.headers ?? {}),
		},
	});

	const payload = await parseJsonSafely(response);

	if (!response.ok) {
		throw new PaymentHubApiError(
			describePaymentHubError(payload, response.status),
			response.status,
			payload,
		);
	}

	return payload as T;
}

/**
 * Pay returns `{ message, errors?, code? }`; validation failures list field problems in `errors`.
 * Keep that detail in the thrown message so callers (and coding agents) can see what to fix.
 */
function describePaymentHubError(payload: unknown, status: number): string {
	const body =
		typeof payload === "object" && payload !== null
			? (payload as {
					message?: unknown;
					error?: unknown;
					errors?: unknown;
					code?: unknown;
				})
			: {};
	const base =
		typeof body.message === "string"
			? body.message
			: typeof body.error === "string"
				? body.error
				: typeof payload === "string" && payload.trim()
					? payload.trim().slice(0, 300)
					: `Payment Hub request failed with status ${status}`;
	const parts = [base];
	if (typeof body.code === "string") parts.push(`code=${body.code}`);
	if (body.errors !== undefined) {
		try {
			parts.push(`details=${JSON.stringify(body.errors).slice(0, 500)}`);
		} catch {
			// ignore details that cannot be serialized
		}
	}
	return parts.join(" | ");
}

function normalizeProduct(raw: unknown): PaymentHubProduct {
	const item = (raw ?? {}) as Record<string, unknown>;
	const embeddedPrice =
		item.price && typeof item.price === "object"
			? (item.price as Record<string, unknown>)
			: null;

	return {
		id: String(item.id ?? ""),
		ownerUserId:
			typeof item.ownerUserId === "string"
				? item.ownerUserId
				: typeof item.owner_user_id === "string"
					? item.owner_user_id
					: null,
		userId:
			typeof item.userId === "string"
				? item.userId
				: typeof item.user_id === "string"
					? item.user_id
					: null,
		name: String(item.name ?? ""),
		description: typeof item.description === "string" ? item.description : null,
		active: typeof item.active === "boolean" ? item.active : undefined,
		price: embeddedPrice
			? {
					id:
						typeof embeddedPrice.id === "string" ? embeddedPrice.id : undefined,
					amount: String(embeddedPrice.amount ?? ""),
					currency: String(embeddedPrice.currency ?? ""),
					type:
						embeddedPrice.type === "one_time" ||
						embeddedPrice.type === "recurring"
							? embeddedPrice.type
							: undefined,
					interval:
						typeof embeddedPrice.interval === "string"
							? embeddedPrice.interval
							: null,
				}
			: null,
		prices: Array.isArray(item.prices)
			? item.prices
					.filter(
						(price): price is Record<string, unknown> =>
							!!price && typeof price === "object",
					)
					.map((price) => ({
						id: typeof price.id === "string" ? price.id : undefined,
						amount: String(price.amount ?? ""),
						currency: String(price.currency ?? ""),
						type:
							price.type === "one_time" || price.type === "recurring"
								? price.type
								: undefined,
						interval:
							typeof price.interval === "string" ? price.interval : null,
					}))
			: undefined,
		createdAt:
			typeof item.createdAt === "string"
				? item.createdAt
				: typeof item.created_at === "string"
					? item.created_at
					: undefined,
		updatedAt:
			typeof item.updatedAt === "string"
				? item.updatedAt
				: typeof item.updated_at === "string"
					? item.updated_at
					: undefined,
	};
}

function normalizeProductsResponse(payload: unknown): PaymentHubProduct[] {
	if (Array.isArray(payload)) {
		return payload.map(normalizeProduct);
	}

	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;

		if (Array.isArray(record.products)) {
			return record.products.map(normalizeProduct);
		}

		if (Array.isArray(record.data)) {
			return record.data.map(normalizeProduct);
		}
	}

	return [];
}

/**
 * Reads the hub's `livemode` flag. Anything other than an explicit `false`
 * counts as live, so older hub responses without the field stay live.
 */
export function readLivemode(record: Record<string, unknown>): boolean {
	const value = record.livemode ?? record.live_mode;
	return !(value === false || value === "false");
}

function normalizeTransaction(raw: unknown): PaymentHubTransaction {
	const item = (raw ?? {}) as Record<string, unknown>;
	const product =
		item.product && typeof item.product === "object"
			? (item.product as Record<string, unknown>)
			: null;
	const price =
		item.price && typeof item.price === "object"
			? (item.price as Record<string, unknown>)
			: null;

	return {
		id: String(item.id ?? ""),
		productId:
			typeof item.productId === "string"
				? item.productId
				: typeof item.product_id === "string"
					? item.product_id
					: typeof product?.id === "string"
						? product.id
						: null,
		userId:
			typeof item.userId === "string"
				? item.userId
				: typeof item.user_id === "string"
					? item.user_id
					: null,
		priceId:
			typeof item.priceId === "string"
				? item.priceId
				: typeof item.price_id === "string"
					? item.price_id
					: typeof price?.id === "string"
						? price.id
						: null,
		amount:
			typeof item.amount === "number" || typeof item.amount === "string"
				? item.amount
				: typeof price?.amount === "number" || typeof price?.amount === "string"
					? price.amount
					: null,
		currency:
			typeof item.currency === "string"
				? item.currency
				: typeof price?.currency === "string"
					? price.currency
					: null,
		status: typeof item.status === "string" ? item.status : null,
		customerEmail:
			typeof item.customerEmail === "string"
				? item.customerEmail
				: typeof item.customer_email === "string"
					? item.customer_email
					: null,
		customerName:
			typeof item.customerName === "string"
				? item.customerName
				: typeof item.customer_name === "string"
					? item.customer_name
					: null,
		livemode: readLivemode(item),
		source: typeof item.source === "string" ? item.source : null,
		product: product
			? {
					id: typeof product.id === "string" ? product.id : null,
					name: typeof product.name === "string" ? product.name : null,
					description:
						typeof product.description === "string"
							? product.description
							: null,
				}
			: undefined,
		price: price
			? {
					id: typeof price.id === "string" ? price.id : null,
					amount:
						typeof price.amount === "number" || typeof price.amount === "string"
							? price.amount
							: null,
					currency:
						typeof price.currency === "string" ? price.currency : null,
					interval:
						typeof price.interval === "string" ? price.interval : null,
				}
			: undefined,
		createdAt:
			typeof item.createdAt === "string"
				? item.createdAt
				: typeof item.created_at === "string"
					? item.created_at
					: undefined,
	};
}

function normalizeTransactionsResponse(payload: unknown): PaymentHubTransaction[] {
	if (Array.isArray(payload)) {
		return payload.map(normalizeTransaction);
	}

	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;

		if (Array.isArray(record.transactions)) {
			return record.transactions.map(normalizeTransaction);
		}

		if (Array.isArray(record.data)) {
			return record.data.map(normalizeTransaction);
		}
	}

	return [];
}

function normalizeWebhook(raw: unknown): PaymentHubWebhook {
	const item = (raw ?? {}) as Record<string, unknown>;

	return {
		id: String(item.id ?? ""),
		url: String(item.url ?? ""),
		events: Array.isArray(item.events)
			? item.events.filter((event): event is string => typeof event === "string")
			: [],
		secret: typeof item.secret === "string" ? item.secret : null,
		isActive:
			typeof item.isActive === "boolean"
				? item.isActive
				: typeof item.is_active === "boolean"
					? item.is_active
					: undefined,
		userId:
			typeof item.userId === "string"
				? item.userId
				: typeof item.user_id === "string"
					? item.user_id
					: null,
		lastTriggeredAt:
			typeof item.lastTriggeredAt === "string"
				? item.lastTriggeredAt
				: typeof item.last_triggered_at === "string"
					? item.last_triggered_at
					: null,
		createdAt:
			typeof item.createdAt === "string"
				? item.createdAt
				: typeof item.created_at === "string"
					? item.created_at
					: undefined,
		updatedAt:
			typeof item.updatedAt === "string"
				? item.updatedAt
				: typeof item.updated_at === "string"
					? item.updated_at
					: undefined,
	};
}

function normalizeWebhooksResponse(payload: unknown): PaymentHubWebhook[] {
	if (Array.isArray(payload)) {
		return payload.map(normalizeWebhook);
	}

	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;

		if (Array.isArray(record.webhooks)) {
			return record.webhooks.map(normalizeWebhook);
		}

		if (Array.isArray(record.data)) {
			return record.data.map(normalizeWebhook);
		}
	}

	return [];
}

export async function listPaymentHubProducts(): Promise<PaymentHubProduct[]> {
	const payload = await paymentHubRequest<unknown>("/products", {
		method: "GET",
	});

	return normalizeProductsResponse(payload);
}

export async function listPaymentHubTransactions(params?: {
	status?: string | null;
	createdAfter?: number | null;
}): Promise<PaymentHubTransaction[]> {
	const query = new URLSearchParams();

	if (params?.status) {
		query.set("status", params.status);
	}

	if (typeof params?.createdAfter === "number") {
		query.set("created_after", String(params.createdAfter));
	}

	const payload = await paymentHubRequest<unknown>(
		"/transactions",
		{
			method: "GET",
		},
		query.size > 0 ? query : undefined,
	);

	return normalizeTransactionsResponse(payload);
}

export async function getPaymentHubDashboardMetrics(): Promise<PaymentHubDashboardMetrics> {
	return paymentHubRequest<PaymentHubDashboardMetrics>("/dashboard/metrics", {
		method: "GET",
	});
}

export async function getPaymentHubRevenue(
	days = 7,
): Promise<PaymentHubRevenuePoint[]> {
	const query = new URLSearchParams({
		days: String(days),
	});

	const payload = await paymentHubRequest<unknown>(
		"/revenue",
		{ method: "GET" },
		query,
	);

	if (Array.isArray(payload)) {
		return payload as PaymentHubRevenuePoint[];
	}

	if (payload && typeof payload === "object") {
		const record = payload as Record<string, unknown>;

		if (Array.isArray(record.data)) {
			return record.data as PaymentHubRevenuePoint[];
		}

		if (Array.isArray(record.revenue)) {
			return record.revenue as PaymentHubRevenuePoint[];
		}
	}

	return [];
}

export async function createPaymentHubPaymentLink(
	input: CreatePaymentHubPaymentLinkInput,
): Promise<PaymentHubPaymentLinkResponse> {
	const customerEmail = input.customerEmail?.trim() || undefined;
	const body = {
		productId: input.productId,
		userId: input.userId,
		...(customerEmail ? { customerEmail } : {}),
		customFields: {
			buyerEmail:
				input.requireBuyerEmail ??
				Boolean(customerEmail ?? input.buyerEmail),
			buyerName: input.requireBuyerName ?? false,
		},
		successUrl: input.successUrl ?? getPaymentSuccessUrl(),
		cancelUrl: input.cancelUrl ?? getPaymentCancelUrl(),
	};

	return paymentHubRequest<PaymentHubPaymentLinkResponse>(
		"/create-payment-link",
		{
			method: "POST",
			body: JSON.stringify(body),
		},
	);
}

export async function getProductQuickPaymentLink(params: {
	productId: string;
	userId: string;
	/** The signed-in user's verified email; never one typed into a form. */
	email?: string | null;
	successUrl?: string | null;
	cancelUrl?: string | null;
}): Promise<PaymentHubPaymentLinkResponse> {
	const query = new URLSearchParams({
		userId: params.userId,
	});

	if (params.email) {
		query.set("email", params.email);
	}

	if (params.successUrl) {
		query.set("successUrl", params.successUrl);
	}

	if (params.cancelUrl) {
		query.set("cancelUrl", params.cancelUrl);
	}

	return paymentHubRequest<PaymentHubPaymentLinkResponse>(
		`/products/${encodeURIComponent(params.productId)}/payment-link`,
		{ method: "GET" },
		query,
	);
}

export async function listPaymentHubWebhooks(): Promise<PaymentHubWebhook[]> {
	const payload = await paymentHubRequest<unknown>("/webhooks", {
		method: "GET",
	});

	return normalizeWebhooksResponse(payload);
}

export async function createPaymentHubWebhook(input: {
	name: string;
	url: string;
	events: string[];
	isActive?: boolean;
}): Promise<PaymentHubWebhook> {
	const payload = await paymentHubRequest<unknown>("/webhooks", {
		method: "POST",
		body: JSON.stringify({
			name: input.name,
			url: input.url,
			events: input.events,
			isActive: input.isActive ?? true,
		}),
	});

	return normalizeWebhook(payload);
}

export async function updatePaymentHubWebhook(
	webhookId: string,
	input: {
		name?: string;
		url?: string;
		events?: string[];
		isActive?: boolean;
	},
): Promise<PaymentHubWebhook> {
	const payload = await paymentHubRequest<unknown>(
		`/webhooks/${encodeURIComponent(webhookId)}`,
		{
			method: "PATCH",
			body: JSON.stringify(input),
		},
	);

	return normalizeWebhook(payload);
}

export function toPaymentHubUserId(userId: string): string {
	const trimmed = userId.trim();

	if (trimmed.length >= 13) return trimmed;

	return `user_${trimmed.padEnd(13, "0")}`;
}
