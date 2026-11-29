"use client";

import axios, { type AxiosRequestConfig } from "axios";
import { useAdminStore } from "@/src/store/admin-store";
import { getActiveApiUrl, markApiUrlReachable, nextApiUrlAfter, shouldTryApiFallback } from "@/src/lib/api-base";
import type { PlatformStatus } from "../../../../shared/src/platform-status";
import type { FestivalThemeConfig, FestivalThemeState } from "../../../../shared/src/festival-theme";
import type { ServiceAreaConfig } from "../../../../shared/src/service-area";
import type {
  AdminUser,
  AdminAccess,
  AnalyticsSummary,
  DashboardAnalytics,
  ApiEnvelope,
  AuthSession,
  Coupon,
  CouponRedemption,
  DeliveryPartnerProfile,
  DeliveryBatch,
  DeliveryRequest,
  MeasurementVisit,
  MeResponse,
  Order,
  Payment,
  SettingRecord,
  LiveAlertEmailSettings,
  SupportTicket,
  TailorProfile,
  TailorQuote,
  TailoringRequest,
  BugReport,
  AccountChangeRequest,
  CatalogService,
  SupportStats,
  WalletPayoutRow,
  WalletDetail,
  FinancialLedgerEntry,
  DeliveryFareSettings,
  OperationalAlert,
  AdminActivityLog,
  AdminOrderMetadata,
  SystemHealth,
  NotificationCampaign,
  MarketingAudienceSummary,
  CustomerProfile,
} from "@/src/types/admin";

let adminRefreshPromise: Promise<string | undefined> | undefined;
const isCookieAuthRequest = (url?: string) => /^\/auth\/(request-otp|verify-otp|refresh|logout)$/.test(url ?? "");

export const api = axios.create({
  baseURL: getActiveApiUrl(),
  withCredentials: true,
  headers: {
    "Content-Type": "application/json"
  }
});

api.interceptors.request.use((config) => {
  config.baseURL = isCookieAuthRequest(config.url) ? "/api" : getActiveApiUrl();
  const token = useAdminStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

async function refreshAdminAccessToken() {
  const previousToken = useAdminStore.getState().token;
  const refreshToken = useAdminStore.getState().refreshToken;
  let apiUrl: string | undefined = getActiveApiUrl();
  let lastError: unknown;
  while (apiUrl) {
    try {
      const response = await axios.post<ApiEnvelope<{ accessToken: string; refreshToken?: string }>>("/api/auth/refresh", refreshToken ? { refreshToken } : {}, { withCredentials: true, timeout: 30000 });
      const session = response.data.data;
      if (useAdminStore.getState().token !== previousToken) return useAdminStore.getState().token ?? undefined;
      useAdminStore.getState().setSession(session);
      return session.accessToken;
    } catch (error) {
      lastError = error;
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (!shouldTryApiFallback(status)) throw error;
      apiUrl = nextApiUrlAfter(apiUrl);
    }
  }
  throw lastError;
}

export async function restoreAdminSession() {
  adminRefreshPromise ??= refreshAdminAccessToken().finally(() => {
    adminRefreshPromise = undefined;
  });
  return adminRefreshPromise;
}

export async function logoutAdminSession() {
  try {
    await api.post("/auth/logout", {});
  } finally {
    useAdminStore.getState().logout();
  }
}

api.interceptors.response.use(
  (response) => {
    if (response.config.baseURL && !isCookieAuthRequest(response.config.url)) markApiUrlReachable(response.config.baseURL);
    return response;
  },
  async (error) => {
    const originalRequest = error.config as (AxiosRequestConfig & { _retry?: boolean; _apiFallbackBaseUrl?: string }) | undefined;
    const status = error?.response?.status as number | undefined;
    if (isCookieAuthRequest(originalRequest?.url)) return Promise.reject(error);
    if (originalRequest && shouldTryApiFallback(status)) {
      const fallbackUrl = nextApiUrlAfter(originalRequest._apiFallbackBaseUrl ?? originalRequest.baseURL ?? getActiveApiUrl());
      if (fallbackUrl) {
        originalRequest._apiFallbackBaseUrl = fallbackUrl;
        originalRequest.baseURL = fallbackUrl;
        markApiUrlReachable(fallbackUrl);
        return api(originalRequest);
      }
    }
    if (error?.response?.status === 401) {
      const message = String(error.response?.data?.message ?? "Session expired");
      if (!/signed in on another device/i.test(message) && originalRequest && !originalRequest._retry) {
        originalRequest._retry = true;
        try {
          const currentToken = useAdminStore.getState().token;
          const usedToken = originalRequest.headers?.Authorization;
          const nextToken = currentToken && usedToken !== `Bearer ${currentToken}`
            ? currentToken
            : await restoreAdminSession();
          if (nextToken) {
            originalRequest.headers = { ...originalRequest.headers, Authorization: `Bearer ${nextToken}` };
            return api(originalRequest);
          }
        } catch (refreshError) {
          const refreshStatus = axios.isAxiosError(refreshError) ? refreshError.response?.status : undefined;
          // Network outages and server errors do not revoke a valid session.
          if (refreshStatus !== 401 && refreshStatus !== 403) return Promise.reject(refreshError);
        }
      }
      if (/signed in on another device/i.test(message)) useAdminStore.getState().invalidateSession(message);
      else useAdminStore.getState().invalidateSession("Your admin session expired. Please log in again.");
    }
    return Promise.reject(error);
  }
);

async function unwrap<T>(request: Promise<{ data: ApiEnvelope<T> }>) {
  const response = await request;
  return response.data.data;
}

export function extractError(error: unknown) {
  if (axios.isAxiosError(error)) {
    const responseData = error.response?.data as {
      message?: unknown;
      issues?: { formErrors?: unknown[]; fieldErrors?: Record<string, unknown[]> };
    } | undefined;
    const message = String(responseData?.message ?? error.message ?? "Request failed");
    if (message === "Validation failed" && responseData?.issues) {
      const details = [
        ...(responseData.issues.formErrors ?? []).map((issue) => String(issue)),
        ...Object.entries(responseData.issues.fieldErrors ?? {}).flatMap(([field, issues]) =>
          (issues ?? []).map((issue) => `${field}: ${String(issue)}`)
        )
      ].filter(Boolean);
      if (details.length) return `${message}: ${details.join("; ")}`;
    }
    return message;
  }
  return error instanceof Error ? error.message : "Request failed";
}

export async function requestOtp(phone: string) {
  return unwrap<{ expiresAt: string; provider: "twofactor" }>(api.post("/auth/request-otp", { phone, role: "ADMIN", platform: "ADMIN_PANEL" }));
}

export type OtpDeliveryStatus = "PENDING" | "DELIVERED" | "FAILED" | "REJECTED" | "REQUEST_FAILED";
export type OtpPeriod = "24h" | "7d" | "30d" | "lifetime";
export type OtpDeliveryHistory = {
  checkedAt: string;
  callbackConfigured: boolean;
  lastReportAt: string | null;
  historyStartedAt: string | null;
  legacyAcceptedWithoutDetails: number;
  periodCounts: Record<OtpPeriod, number>;
  window: { period: OtpPeriod; start: string | null; end: string };
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  counts: Record<OtpDeliveryStatus, number>;
  rows: Array<{ id: string; phone: string; role: string | null; status: OtpDeliveryStatus; requestedAt: string; acceptedAt: string | null; reportedAt: string | null; failureReason: string | null }>;
};

export function getOtpDeliveries(params: { phone?: string; status?: string; period?: OtpPeriod; page?: number; pageSize?: number }) {
  return unwrap<OtpDeliveryHistory>(api.get("/admin/otp-deliveries", { params }));
}

export function getOtpDeliveryCallbackSetup() {
  return unwrap<{ url: string }>(api.get("/admin/otp-deliveries/callback-setup"));
}

export async function verifyOtp(phone: string, otp: string) {
  return unwrap<AuthSession>(api.post("/auth/verify-otp", { phone, otp, role: "ADMIN", platform: "ADMIN_PANEL" }));
}

export async function getAdminGoogleSignInUrl() {
  const response = await fetch("/api/auth/google/start", { cache: "no-store" });
  const payload = await response.json() as ApiEnvelope<{ authorizationUrl: string }> & { message?: string };
  if (!response.ok || !payload.data?.authorizationUrl) throw new Error(payload.message ?? "Google sign-in is temporarily unavailable");
  return payload.data.authorizationUrl;
}

export async function getMe() {
  return unwrap<MeResponse>(api.get("/auth/me"));
}

export async function getAnalytics() {
  return unwrap<AnalyticsSummary>(api.get("/analytics"));
}

export async function getOrders(params?: AxiosRequestConfig["params"]) {
  return unwrap<Order[]>(api.get("/orders", { params }));
}

export async function getCatalog() {
  return unwrap<CatalogService[]>(api.get("/catalog"));
}

export type AdminCreateOrderPayload = {
  customerId: string;
  address: {
    name: string;
    phone: string;
    line1: string;
    line2?: string;
    city: string;
    state: string;
    pincode: string;
    landmark?: string;
    isDefault: boolean;
  };
  pickupScheduledAt: string;
  paymentMethod: "COD" | "ONLINE" | "UPI";
  instructions?: string;
  items: Array<{ serviceId: string; quantity: number; instructions?: string }>;
};

export async function createAdminOrder(payload: AdminCreateOrderPayload) {
  return unwrap<Order>(api.post("/admin/orders", payload));
}

export type UploadedTailoringMedia = {
  url: string;
  publicId: string;
  resourceType: "image" | "video" | "audio";
  bytes: number;
  format?: string;
  originalName?: string;
};

export type AdminTailoringCheckoutResponse =
  | { mode: "cod" | "test" | "confirmed"; request: TailoringRequest; testMode?: boolean }
  | {
      mode: "online";
      request: TailoringRequest;
      quote: TailorQuote;
      razorpay: {
        keyId: string;
        orderId: string;
        amount: number;
        currency: string;
        name: string;
        description: string;
        prefill?: { name?: string; contact?: string };
      };
    }
  | {
      mode: "admin_qr";
      request: TailoringRequest;
      quote: TailorQuote;
      razorpayQr: { id: string; imageUrl: string; paymentUrl: string; amount: number; currency: string; closeBy?: number };
    };

export async function reverseGeocodeAdminLocation(lat: number, lng: number) {
  return unwrap<{
    formattedAddress: string;
    latitude: number;
    longitude: number;
    area?: string;
    locality?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    route?: string;
    houseNumber?: string;
  }>(
    api.get("/location/reverse-geocode", { params: { lat, lng } })
  );
}

export async function uploadAdminTailoringMedia(files: File[]) {
  const form = new FormData();
  files.forEach((file) => form.append("media", file));
  return unwrap<UploadedTailoringMedia[]>(api.post("/tailoring-requests/media", form, { headers: { "Content-Type": "multipart/form-data" } }));
}

export async function createAdminTailoringRequest(payload: Record<string, unknown>) {
  return unwrap<TailoringRequest>(api.post("/tailoring-requests", payload));
}

export async function getAdminTailorQuotes(requestId: string) {
  return unwrap<TailorQuote[]>(api.get(`/tailoring-requests/${requestId}/quotes`));
}

export async function alertAdminNoQuote(requestId: string) {
  return unwrap<{ alerted: boolean; quoteCount?: number }>(api.post(`/tailoring-requests/${requestId}/no-quote-alert`, {}));
}

export async function uploadAdminTailoringAuditMedia(requestId: string, stage: "RECEIVED" | "STITCHED", files: File[]) {
  const form = new FormData();
  form.append("stage", stage);
  files.forEach((file) => form.append("media", file));
  return unwrap<TailoringRequest>(api.post(`/tailoring-requests/${requestId}/audit-media`, form, { headers: { "Content-Type": "multipart/form-data" } }));
}

export async function deleteAdminTailoringAuditMedia(requestId: string, stage: "RECEIVED" | "STITCHED", url: string) {
  return unwrap<TailoringRequest>(api.delete(`/tailoring-requests/${requestId}/audit-media`, { data: { stage, url } }));
}

export async function selectAdminTailorQuote(requestId: string, quoteId: string) {
  return unwrap<{ request: TailoringRequest; quote: TailorQuote }>(api.post(`/tailoring-requests/${requestId}/quotes/${quoteId}/select`, {}));
}

export async function startAdminTailoringCheckout(requestId: string, payload: Record<string, unknown>) {
  return unwrap<AdminTailoringCheckoutResponse>(api.post(`/tailoring-requests/${requestId}/checkout`, payload));
}

export async function verifyAdminTailoringCheckout(requestId: string, payload: { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string }) {
  return unwrap<TailoringRequest>(api.post(`/tailoring-requests/${requestId}/checkout/verify`, payload));
}

export async function recoverAdminTailoringCheckout(requestId: string) {
  return unwrap<{ status: "paid" | "pending" | "failed"; request?: TailoringRequest; message?: string }>(api.get(`/tailoring-requests/${requestId}/checkout/status`));
}

export async function getTailoringRequests() {
  return unwrap<TailoringRequest[]>(api.get("/tailoring-requests"));
}

export async function getDeliveryRequests() {
  return unwrap<DeliveryRequest[]>(api.get("/delivery-requests"));
}

export type AdminOrderOtp = {
  taskId: string;
  orderId: string;
  type: string;
  stage: "pickup" | "drop";
  otp: string;
  verified: boolean;
  taskStatus: string;
};

export async function getAdminOrderOtps(orderId: string) {
  return unwrap<AdminOrderOtp[]>(api.get(`/delivery-requests/order/${orderId}/otps`));
}

export async function getDeliveryRequestById(requestId: string) {
  return unwrap<DeliveryRequest>(api.get(`/delivery-requests/${requestId}`));
}

export type DeliveryRescheduleOption = {
  deliveryRound: "ONE_PM" | "SIX_PM";
  roundAt: string;
  lockAt: string;
  label: string;
};

export async function getDeliveryRescheduleOptions(requestId: string) {
  return unwrap<DeliveryRescheduleOption[]>(api.get(`/delivery-requests/${requestId}/reschedule-options`));
}

export async function rescheduleAdminDelivery(requestId: string, option: Pick<DeliveryRescheduleOption, "deliveryRound" | "roundAt">) {
  return unwrap<{ task: DeliveryRequest }>(api.patch(`/delivery-requests/${requestId}/reschedule`, option));
}

export async function failAdminDelivery(requestId: string, payload: { reason: string; note?: string }) {
  return unwrap<DeliveryRequest>(api.post(`/delivery-requests/${requestId}/fail`, payload));
}

export async function getDeliveryRetries() {
  return unwrap<DeliveryRequest[]>(api.get("/admin/delivery-retries"));
}

export async function getDeliveryBatches() {
  return unwrap<DeliveryBatch[]>(api.get("/admin/delivery-batches"));
}

export async function getDashboardAnalytics(params: { start: string; endExclusive: string; lifetime?: boolean }) {
  return unwrap<DashboardAnalytics>(api.get("/admin/analytics/dashboard", { params }));
}

export async function updateRealizedFinanceAdjustment(payload: {
  orderId: string;
  collectedAmount: number;
  stitchingCost: number;
  measurementCost: number;
  deliveryCost: number;
  packagingCost: number;
}) {
  const { orderId, ...body } = payload;
  return unwrap(api.patch(`/admin/orders/${encodeURIComponent(orderId)}/realized-finance`, body));
}

export async function getMeasurementVisits() {
  return unwrap<MeasurementVisit[]>(api.get("/measurement-visits"));
}

export function getAdminMeasurementVisit(id: string) {
  return unwrap<MeasurementVisit>(api.get(`/admin/measurement-visits/${encodeURIComponent(id)}`));
}

export type TailorActivityLink = { id: string; source: "ORDER" | "TAILORING_REQUEST" | "MEASUREMENT" };
export type TailorActivity = {
  checkedAt: string;
  summary: { orders: number; completedOrders: number; activeOrders: number; cancelledOrders: number; measurementAssignments: number; completedMeasurements: number; recordedEarnings: number; paidOut: number; walletBalance: number };
  orders: Array<{ id: string; source: "ORDER" | "TAILORING_REQUEST"; number: string; status: string; customerName: string; customerPhone: string | null; amount: number; createdAt: string | null }>;
  measurementVisits: Array<{ id: string; number: string; requestId: string; customerName: string; status: string; scheduledAt: string | null; submittedAt: string | null; payout: number }>;
  earnings: Array<{ id: string; category: string; direction: "CREDIT" | "DEBIT"; amount: number; remarks: string | null; createdAt: string | null; link: TailorActivityLink | null }>;
};

export function getAdminTailorActivity(id: string) {
  return unwrap<TailorActivity>(api.get(`/admin/tailors/${encodeURIComponent(id)}/activity`));
}

export async function assignMeasurementVisit(payload: { visitId: string; tailorId: string }) {
  const { visitId, ...body } = payload;
  return unwrap<MeasurementVisit>(api.patch(`/admin/measurement-visits/${visitId}/assign`, body));
}

export async function getOperationalAlerts(status?: "OPEN" | "ACKNOWLEDGED" | "RESOLVED") {
  return unwrap<OperationalAlert[]>(api.get("/admin/operational-alerts", { params: status ? { status } : undefined }));
}

export async function updateOperationalAlert(payload: { alertId: string; status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED" }) {
  const { alertId, ...body } = payload;
  return unwrap<OperationalAlert>(api.patch(`/admin/operational-alerts/${alertId}`, body));
}

export async function deleteOperationalAlert(alertId: string) {
  return unwrap<{ id: string }>(api.delete(`/admin/operational-alerts/${alertId}`));
}

export async function sendAdminNotification(payload: {
  channel: "push"; target: "everyone" | "customers" | "tailors" | "delivery" | "customer" | "tailor" | "delivery_partner"; targetUserId?: string; title: string; body: string; sendMode: "now" | "schedule"; scheduledAt?: string | null;
  payloadVersion?: 1; category?: NotificationCampaign["category"]; bodyFormat?: NotificationCampaign["bodyFormat"]; richBody?: NotificationCampaign["richBody"]; style?: NotificationCampaign["style"]; largeIconUrl?: string | null; imageUrl?: string | null; action?: NotificationCampaign["action"] | null; isTest?: boolean;
}) {
  return unwrap<{ ok: boolean; recipients: number; campaign: NotificationCampaign; delivery?: { deviceCount: number; successCount: number; failureCount: number } }>(api.post("/notifications/admin-send", payload));
}

export async function getAdminNotificationCampaigns() {
  return unwrap<NotificationCampaign[]>(api.get("/notifications/admin-campaigns"));
}

export async function getAdminActivityLogs() {
  return unwrap<AdminActivityLog[]>(api.get("/admin/activity-logs"));
}

export async function getAdminOrderMetadata() {
  return unwrap<AdminOrderMetadata[]>(api.get("/admin/order-metadata"));
}

export async function updateAdminOrderMetadata(payload: { orderId: string; priority?: AdminOrderMetadata["priority"]; note?: string }) {
  const { orderId, ...body } = payload;
  return unwrap<AdminOrderMetadata>(api.patch(`/admin/orders/${orderId}/metadata`, body));
}

export async function downloadAdminOrderImages(orderId: string) {
  const response = await api.get<Blob>(`/admin/orders/${orderId}/images.zip`, { responseType: "blob", timeout: 120000 });
  return response.data;
}

export async function downloadAdminOrderInvoice(orderId: string) {
  const response = await api.get<Blob>(`/admin/orders/${orderId}/invoice.pdf`, { responseType: "blob", timeout: 60000 });
  return response.data;
}

export async function getAdminOrderQuotes(orderId: string) {
  return unwrap<TailorQuote[]>(api.get(`/admin/orders/${orderId}/quotes`));
}

export async function updateAdminOrderQuote(payload: { orderId: string; quoteId: string; price?: number; estimatedDays?: number; estimatedHours?: number | null; message?: string }) {
  const { orderId, quoteId, ...body } = payload;
  return unwrap<TailorQuote>(api.patch(`/admin/orders/${orderId}/quotes/${quoteId}`, body));
}

export async function updateAdminOrderPricing(payload: { orderId: string; quoteAmount?: number; deliveryFee?: number; deliveryMode?: "STANDARD" | "EXPRESS" | "INSTANT"; platformFee?: number; smallOrderFee?: number; homeMeasurementFee?: number; discount?: number; collectedAmount?: number; correctionReason?: string }) {
  const { orderId, ...body } = payload;
  return unwrap<{ id: string; quoteAmount: number; deliveryFee: number; deliveryMode: "STANDARD" | "EXPRESS" | "INSTANT"; platformFee: number; smallOrderFee: number; homeMeasurementFee: number; discount: number; totalAmount: number; collectedAmount?: number }>(api.patch(`/admin/orders/${orderId}/pricing`, body));
}

export async function manuallyCompleteTailoringRequest(payload: { requestId: string; collectedAmount: number }) {
  const { requestId, ...body } = payload;
  return unwrap<TailoringRequest>(api.post(`/admin/tailoring-requests/${encodeURIComponent(requestId)}/manual-complete`, { ...body, confirmDelivered: true, confirmCodCollected: true }));
}

export type AdminAssignmentCandidate<T extends TailorProfile | DeliveryPartnerProfile> = {
  profile: T;
  distanceMeters: number | null;
  locationLabel: string;
};

export async function getAdminAssignmentCandidates<T extends TailorProfile | DeliveryPartnerProfile>(params: {
  role: "TAILOR" | "DELIVERY_PARTNER";
  orderId?: string;
  customerId?: string;
  address?: string;
}) {
  return unwrap<{ originLabel: string; candidates: Array<AdminAssignmentCandidate<T>> }>(api.get("/admin/assignment-candidates", { params }));
}

export async function reportAdminOrderIssue(payload: { orderId: string; message?: string }) {
  return unwrap<OperationalAlert>(api.post(`/admin/orders/${payload.orderId}/issues`, { message: payload.message ?? "Order requires admin review" }));
}

export async function permanentlyDeleteAdminOrder(payload: { orderId: string; confirmation: string }) {
  const { orderId, confirmation } = payload;
  return unwrap<{ deleted: true; id: string; identifier: string }>(api.delete(`/admin/orders/${orderId}`, { data: { confirmation } }));
}

export type AdminPartnerProfileUpdate = {
  name?: string;
  phone?: string;
  email?: string;
  avatarUrl?: string;
  displayName?: string;
  shopName?: string;
  specialization?: string[];
  vehicleNumber?: string;
  deliveryType?: "PICKUP" | "DROP";
  assignedArea?: string;
  isAvailable?: boolean;
  workingHours?: unknown;
  verification?: Record<string, unknown>;
};

export async function updateAdminTailorProfile(payload: { tailorId: string; updates: AdminPartnerProfileUpdate }) {
  return unwrap<TailorProfile>(api.patch(`/admin/tailors/${payload.tailorId}`, payload.updates));
}

export async function updateAdminDeliveryProfile(payload: { partnerId: string; updates: AdminPartnerProfileUpdate }) {
  return unwrap<DeliveryPartnerProfile>(api.patch(`/admin/delivery-partners/${payload.partnerId}`, payload.updates));
}

export async function getAdminPartnerProfileChangeLog(payload: { profileId: string; role: "TAILOR" | "DELIVERY_PARTNER" }) {
  const path = payload.role === "TAILOR" ? "tailors" : "delivery-partners";
  return unwrap<AdminActivityLog[]>(api.get(`/admin/${path}/${payload.profileId}/change-log`));
}

export async function getSystemHealth() {
  return unwrap<SystemHealth>(api.get("/admin/system-health"));
}

export async function getMarketingSignups() {
  return unwrap<MarketingAudienceSummary>(api.get("/admin/marketing-signups"));
}

export async function updateAdminProfile(payload: { name: string; avatarUri?: string }) {
  return unwrap<MeResponse>(api.patch("/auth/me", payload));
}

export type DynamicTranslation = {
  translatedText: string;
  cached: boolean;
  sourceLanguage: "en" | "hi";
  targetLanguage: "en" | "hi";
};

function dynamicTranslationCacheKey(text: string, targetLanguage: "en" | "hi", sourceLanguage: "en" | "hi" | "auto", context: string) {
  return `darji:translation:${sourceLanguage}:${targetLanguage}:${context}:${text.replace(/\s+/g, " ").trim()}`;
}

export async function translateDynamicText(input: { text: string; targetLanguage: "en" | "hi"; sourceLanguage?: "en" | "hi" | "auto"; context?: string }) {
  const sourceLanguage = input.sourceLanguage ?? "auto";
  const context = input.context ?? "general";
  const normalizedText = input.text.replace(/\s+/g, " ").trim();
  if (!normalizedText) return { translatedText: "", cached: true, sourceLanguage: input.targetLanguage, targetLanguage: input.targetLanguage } satisfies DynamicTranslation;
  const cacheKey = dynamicTranslationCacheKey(normalizedText, input.targetLanguage, sourceLanguage, context);
  const cached = typeof window !== "undefined" ? window.localStorage.getItem(cacheKey) : null;
  if (cached) return JSON.parse(cached) as DynamicTranslation;
  const result = await unwrap<DynamicTranslation>(api.post("/translation/translate", {
    text: normalizedText,
    sourceLanguage,
    targetLanguage: input.targetLanguage,
    context
  }));
  if (typeof window !== "undefined") window.localStorage.setItem(cacheKey, JSON.stringify(result));
  return result;
}

export type NotifyDeliveryBatchResult = {
  batchId: string;
  notifiedPartners: number;
  notifiedTasks: number;
  status: string;
};

export async function notifyDeliveryBatch(batchId: string) {
  return unwrap<NotifyDeliveryBatchResult>(api.post(`/admin/delivery-batches/${batchId}/notify`, {}));
}

export async function reassignDeliveryBatchTask(payload: { taskId: string; batchId: string }) {
  const { taskId, ...body } = payload;
  return unwrap<DeliveryRequest>(api.patch(`/admin/delivery-batches/tasks/${taskId}`, body));
}

export async function retryDeliveryNow(taskId: string, payload?: { deliveryRound?: "ONE_PM" | "SIX_PM"; roundAt?: string }) {
  return unwrap<DeliveryRequest>(api.patch(`/admin/delivery-retries/${taskId}/retry-now`, payload ?? {}));
}

export async function resolveDeliveryRetry(taskId: string) {
  return unwrap<DeliveryRequest>(api.patch(`/admin/delivery-retries/${taskId}/resolve`, {}));
}

export async function cancelDeliveryRetry(taskId: string) {
  return unwrap<DeliveryRequest>(api.patch(`/admin/delivery-retries/${taskId}/cancel`, {}));
}

export async function getTailors() {
  return unwrap<TailorProfile[]>(api.get("/tailors", { params: { verification: "submitted" } }));
}

export async function getDeliveryPartners() {
  return unwrap<DeliveryPartnerProfile[]>(api.get("/delivery-partners", { params: { verification: "submitted" } }));
}

export async function getUsers() {
  return unwrap<AdminUser[]>(api.get("/users"));
}

export async function getCustomerProfile(customerId: string) {
  return unwrap<CustomerProfile>(api.get(`/admin/customers/${customerId}/profile`));
}

export async function getOrderById(orderId: string) {
  return unwrap<Order>(api.get(`/orders/${orderId}`));
}

export async function getTailoringRequestById(requestId: string) {
  return unwrap<TailoringRequest>(api.get(`/tailoring-requests/${requestId}`));
}

export async function getPayments() {
  return unwrap<Payment[]>(api.get("/payments"));
}

export async function getWalletPayouts(userType: "TAILOR" | "DELIVERY_PARTNER", period?: { weekStart?: string; weekEnd?: string; payoutKind?: "TAILOR" | "DELIVERY" | "MEASUREMENT" }) {
  return unwrap<WalletPayoutRow[]>(api.get("/admin/wallet-payouts", { params: { userType, ...period } }));
}

export async function getFinancialLedger() {
  return unwrap<FinancialLedgerEntry[]>(api.get("/admin/financial-ledger"));
}

export async function getWalletDetail(userId: string, userType: "TAILOR" | "DELIVERY_PARTNER") {
  return unwrap<WalletDetail>(api.get(`/admin/wallets/${userId}`, { params: { userType } }));
}

export async function createWalletPayout(payload: {
  userId: string;
  userType: "TAILOR" | "DELIVERY_PARTNER";
  amount: number;
  receiptUrl: string;
  notes?: string;
  weekStart?: string;
  weekEnd?: string;
  referenceNumber?: string;
}) {
  return unwrap(api.post("/admin/wallet-payouts", payload));
}

export async function getDeliveryFareSettings() {
  return unwrap<DeliveryFareSettings>(api.get("/settings/delivery-fares"));
}

export async function updateDeliveryFareSettings(payload: DeliveryFareSettings) {
  return unwrap<DeliveryFareSettings>(api.put("/settings/delivery-fares", payload));
}

export async function getCoupons() {
  return unwrap<Coupon[]>(api.get("/coupons"));
}

export async function getCouponRedemptions(couponId: string) {
  return unwrap<CouponRedemption[]>(api.get(`/coupons/${couponId}/redemptions`));
}

export async function getSupportTickets() {
  return unwrap<SupportTicket[]>(api.get("/support"));
}

export async function getSettings() {
  return unwrap<SettingRecord[]>(api.get("/settings"));
}

export async function getLiveAlertEmailSettings() {
  return unwrap<LiveAlertEmailSettings>(api.get("/admin/live-alert-email-settings"));
}

export async function updateLiveAlertEmailSettings(settings: LiveAlertEmailSettings) {
  return unwrap<LiveAlertEmailSettings>(api.put("/admin/live-alert-email-settings", settings));
}

export type LiveAlertEmailGmailStatus = { configured: boolean; connected: boolean; email?: string };

export async function getLiveAlertEmailGmailStatus() {
  return unwrap<LiveAlertEmailGmailStatus>(api.get("/admin/live-alert-email-gmail/status"));
}

export async function getLiveAlertEmailGmailAuthorizationUrl() {
  return unwrap<{ authorizationUrl: string }>(api.get("/admin/live-alert-email-gmail/connect"));
}

export async function disconnectLiveAlertEmailGmail() {
  await api.delete("/admin/live-alert-email-gmail");
}

export async function sendLiveAlertEmailTest() {
  return unwrap<{
    alert: OperationalAlert & { emailSentAt?: string };
    delivery: { sent: number; failed: number; recipients: number; skipped: boolean };
  }>(api.post("/admin/live-alert-email-test", {}));
}

export async function getPlatformStatus() {
  return unwrap<PlatformStatus>(api.get("/platform-status"));
}

export async function updatePlatformStatus(payload: PlatformStatus) {
  return unwrap<PlatformStatus>(api.put("/admin/platform-status", payload));
}

export async function getFestivalTheme() {
  return unwrap<FestivalThemeState>(api.get("/festival-theme"));
}

export async function updateFestivalTheme(payload: FestivalThemeConfig) {
  return unwrap<FestivalThemeState>(api.put("/admin/festival-theme", payload));
}

export type PromotionalBannerRecord = {
  id: string; title: string; imageUrl: string; imagePublicId?: string; altText: string; active: boolean; priority: number;
  category: "GENERAL" | "FESTIVAL" | "OFFER" | "ANNOUNCEMENT";
  actionType: "NONE" | "SCREEN" | "COUPONS" | "TAILORING_REQUEST" | "EXTERNAL_URL" | "CONTACT";
  actionDestination: string; startsAt?: string | null; expiresAt?: string | null; requiredFestivalMode?: string; status: "ACTIVE" | "INACTIVE" | "SCHEDULED" | "EXPIRED";
};
export type PromotionalBannerInput = Omit<PromotionalBannerRecord, "id" | "status">;
export async function listPromotionalBanners() { return unwrap<PromotionalBannerRecord[]>(api.get("/admin/promotional-banners")); }
export async function createPromotionalBanner(value: PromotionalBannerInput) { return unwrap<PromotionalBannerRecord>(api.post("/admin/promotional-banners", value)); }
export async function savePromotionalBanner(value: PromotionalBannerInput & { id: string }) { const { id, ...body } = value; return unwrap<PromotionalBannerRecord>(api.put(`/admin/promotional-banners/${id}`, body)); }
export async function removePromotionalBanner(id: string) { return unwrap<{ success: boolean }>(api.delete(`/admin/promotional-banners/${id}`)); }
export async function reorderPromotionalBanners(ids: string[]) { return unwrap<PromotionalBannerRecord[]>(api.put("/admin/promotional-banners/reorder", { ids })); }
export async function uploadPromotionalBannerImage(file: File) {
  const form = new FormData(); form.append("media", file);
  return unwrap<{ url: string; publicId: string; bytes: number; format: string; originalName: string; width: number; height: number }>(api.post("/admin/promotional-banners/media", form, { headers: { "Content-Type": "multipart/form-data" } }));
}

export async function assignOrder(payload: { orderId: string; tailorId?: string; deliveryPartnerId?: string; mode?: "pickup" | "delivery" }) {
  const { orderId, ...body } = payload;
  return unwrap<Order>(api.patch(`/orders/${orderId}/assign`, body));
}

export async function updateOrderStatus(payload: { orderId: string; status: string; cancellationReason?: string }) {
  const { orderId, ...body } = payload;
  return unwrap<Order>(api.patch(`/orders/${orderId}/status`, body));
}

export async function getServiceAreaConfig() {
  return unwrap<ServiceAreaConfig>(api.get("/admin/service-areas"));
}

export async function updateServiceAreaConfig(payload: ServiceAreaConfig) {
  return unwrap<ServiceAreaConfig>(api.put("/admin/service-areas", payload));
}

export type ServiceAreaInterest = {
  id: string;
  userId: string;
  customerName?: string;
  customerPhone?: string;
  address: string;
  latitude: number;
  longitude: number;
  status: "requested" | "notified";
  createdAt: string;
};

export async function getServiceAreaInterests() {
  return unwrap<{ items: ServiceAreaInterest[]; total: number; uniqueCustomers: number }>(api.get("/admin/service-area-interests"));
}

export async function geocodeServiceArea(address: string) {
  return unwrap<{ latitude: number; longitude: number; query: string }>(api.get("/location/geocode", { params: { address } }));
}

export async function updateTailoringWorkStatus(requestId: string, status: "WORKING" | "READY") {
  return unwrap<TailoringRequest>(api.patch(`/tailoring-requests/${requestId}/work-status`, { status }));
}

export async function updateTailoringMeasurementBypass(requestId: string, allowed: boolean, reason?: string) {
  return unwrap<TailoringRequest>(api.patch(`/admin/tailoring-requests/${requestId}/measurement-bypass`, { allowed, reason }));
}

export async function cancelTailoringRequest(requestId: string, reason: string) {
  return unwrap<TailoringRequest>(api.post(`/tailoring-requests/${requestId}/cancel`, { reason }));
}

export async function updateCancellationReason(order: Order, reason: string) {
  const path = order.request ? `/admin/tailoring-requests/${order.request.id ?? order.id}/cancellation-reason` : `/admin/orders/${order.id}/cancellation-reason`;
  return unwrap<Order | TailoringRequest>(api.patch(path, { reason }));
}

export async function updateTailoringCancellationReason(requestId: string, reason: string) {
  return unwrap<TailoringRequest>(api.patch(`/admin/tailoring-requests/${requestId}/cancellation-reason`, { reason }));
}

export async function markPaymentPaid(payload: { paymentId: string; providerRef?: string }) {
  const { paymentId, ...body } = payload;
  return unwrap<Payment>(api.post(`/payments/${paymentId}/success`, body));
}

export async function createCoupon(payload: {
  code: string;
  description: string;
  benefitType: NonNullable<Coupon["benefitType"]>;
  discountType: "FLAT" | "PERCENTAGE";
  discountValue: number;
  minOrderValue: number;
  maxDiscount?: number | null;
  usageLimit?: number | null;
  perCustomerLimit?: number | null;
  maxCampaignDiscount?: number | null;
  startsAt?: string | null;
  expiresAt?: string | null;
  orderEligibilityType: NonNullable<Coupon["orderEligibilityType"]>;
  orderNumber?: number | null;
  orderNumberFrom?: number | null;
  orderNumberTo?: number | null;
  audienceType: NonNullable<Coupon["audienceType"]>;
  selectedCustomerIds: string[];
  inactiveDays?: number | null;
  registeredAfter?: string | null;
  registeredBefore?: string | null;
  orderScope: NonNullable<Coupon["orderScope"]>;
  allowedDeliveryModes: NonNullable<Coupon["allowedDeliveryModes"]>;
  allowedPaymentMethods: NonNullable<Coupon["allowedPaymentMethods"]>;
  isActive: boolean;
}) {
  return unwrap<Coupon>(api.post("/coupons", payload));
}

export async function updateCoupon(payload: { couponId: string } & Partial<Omit<Coupon, "id" | "darjiId" | "createdAt" | "updatedAt" | "usedCount">>) {
  const { couponId, ...body } = payload;
  return unwrap<Coupon>(api.patch(`/coupons/${couponId}`, body));
}

export async function deleteCoupon(couponId: string) {
  return unwrap<{ id: string; deleted: boolean }>(api.delete(`/coupons/${couponId}`));
}

export async function updateSetting(payload: { key: string; value: unknown }) {
  return unwrap<SettingRecord>(api.put(`/settings/${payload.key}`, { value: payload.value }));
}

export type DevelopmentResetResult = {
  deleted: Record<string, number>;
  reset?: Record<string, number>;
  preserved?: Record<string, boolean>;
};

export async function resetOrdersRequestsBatches() {
  return unwrap<DevelopmentResetResult>(api.post("/admin/development/reset-orders", {}));
}

export async function resetEverythingDevelopment() {
  return unwrap<DevelopmentResetResult>(api.post("/admin/development/reset-everything", {}));
}

export async function moderateUser(payload: {
  userId: string;
  action: "ACTIVE" | "SUSPENDED" | "BANNED";
  reason?: string;
  suspendedUntil?: string;
}) {
  const { userId, ...body } = payload;
  return unwrap<AdminUser>(api.patch(`/users/${userId}/moderation`, body));
}

export async function deleteAdminAccount(userId: string) {
  return unwrap<{ userId: string; role: string }>(api.delete(`/admin/users/${userId}`));
}

export async function getAdminAccess() {
  return unwrap<AdminAccess[]>(api.get("/admin/access"));
}

export async function createAdminAccess(payload: { phone?: string; email?: string; name?: string }) {
  return unwrap<AdminAccess>(api.post("/admin/access", payload));
}

export async function deleteAdminAccess(accessId: string) {
  return unwrap<{ id: string }>(api.delete(`/admin/access/${encodeURIComponent(accessId)}`));
}

export async function reviewTailorVerification(payload: {
  tailorId: string;
  status: "VERIFIED" | "REJECTED" | "REUPLOAD_REQUIRED";
  reason?: string;
  reuploadFields?: string[];
}) {
  const { tailorId, ...body } = payload;
  return unwrap<TailorProfile>(api.patch(`/tailors/${tailorId}/verification-review`, body));
}

export async function reviewTailorSample(payload: {
  tailorId: string;
  sampleId: string;
  status: "APPROVED" | "REJECTED";
  reason?: string;
}) {
  const { tailorId, sampleId, ...body } = payload;
  return unwrap<TailorProfile>(api.patch(`/tailors/${tailorId}/samples/${sampleId}`, body));
}

export async function uploadAdminMedia(file: File) {
  const form = new FormData();
  form.append("media", file);
  return unwrap<{ url: string; publicId: string; resourceType: "image" | "video"; bytes: number; format?: string; originalName?: string }>(
    api.post("/admin/media", form, { headers: { "Content-Type": "multipart/form-data" } })
  );
}

export async function reviewDeliveryVerification(payload: {
  partnerId: string;
  status: "VERIFIED" | "REJECTED" | "REUPLOAD_REQUIRED";
  reason?: string;
  deliveryType?: "PICKUP" | "DROP";
  assignedArea?: string;
}) {
  const { partnerId, ...body } = payload;
  return unwrap<DeliveryPartnerProfile>(api.patch(`/delivery-partners/${partnerId}/verification-review`, body));
}

export async function replyToSupportTicket(payload: { ticketId: string; adminResponse?: string; status?: string; priority?: string; assignedTo?: string | null }) {
  const { ticketId, ...body } = payload;
  return unwrap<SupportTicket>(api.patch(`/support/${ticketId}`, body));
}

export async function getSupportStats() {
  return unwrap<SupportStats>(api.get("/support/stats"));
}

export async function getBugReports() {
  return unwrap<BugReport[]>(api.get("/support/bug-reports"));
}

export async function updateBugReport(payload: { bugId: string; status?: string; assignedTo?: string | null }) {
  const { bugId, ...body } = payload;
  return unwrap<BugReport>(api.patch(`/support/bug-reports/${bugId}`, body));
}

export async function getAccountChangeRequests() {
  return unwrap<AccountChangeRequest[]>(api.get("/support/change-requests"));
}

export async function approveAccountChangeRequest(payload: { requestId: string }) {
  return unwrap<AccountChangeRequest>(api.patch(`/support/change-requests/${payload.requestId}/approve`));
}

export async function rejectAccountChangeRequest(payload: { requestId: string; adminNotes?: string }) {
  const { requestId, ...body } = payload;
  return unwrap<AccountChangeRequest>(api.patch(`/support/change-requests/${requestId}/reject`, body));
}

export async function addSupportTicketMessage(payload: {
  ticketId: string;
  text: string;
  type?: string;
  isInternal?: boolean;
  attachments?: string[];
  attachmentUrl?: string;
  attachmentName?: string;
  attachmentSize?: number;
  thumbnail?: string;
}) {
  const { ticketId, ...body } = payload;
  return unwrap<SupportTicket>(api.post(`/support/${ticketId}/messages`, body));
}

export async function addBugReportMessage(payload: {
  bugId: string;
  text: string;
  type?: string;
  isInternal?: boolean;
  attachments?: string[];
  attachmentUrl?: string;
  attachmentName?: string;
  attachmentSize?: number;
  thumbnail?: string;
}) {
  const { bugId, ...body } = payload;
  return unwrap<BugReport>(api.post(`/support/bug-reports/${bugId}/messages`, body));
}

export async function addChangeRequestMessage(payload: {
  requestId: string;
  text: string;
  type?: string;
  isInternal?: boolean;
  attachments?: string[];
  attachmentUrl?: string;
  attachmentName?: string;
  attachmentSize?: number;
  thumbnail?: string;
}) {
  const { requestId, ...body } = payload;
  return unwrap<AccountChangeRequest>(api.post(`/support/change-requests/${requestId}/messages`, body));
}

export async function getAdminReviews() {
  return unwrap<AdminReview[]>(api.get("/admin/reviews"));
}

export async function toggleReviewFeatured(reviewId: string) {
  return unwrap<AdminReview>(api.patch(`/admin/reviews/${reviewId}/featured`));
}

export async function toggleReviewHidden(reviewId: string) {
  return unwrap<AdminReview>(api.patch(`/admin/reviews/${reviewId}/hidden`));
}

export async function deleteReview(reviewId: string) {
  return unwrap<{ id: string; deleted: boolean }>(api.delete(`/admin/reviews/${reviewId}`));
}

export type AdminReview = {
  id: string;
  userId: string;
  orderId: string;
  kind: "tailor" | "delivery" | "app";
  rating: number;
  comment?: string;
  isFeatured: boolean;
  isHidden: boolean;
  createdAt: string;
  orderNumber: string;
  customerAddress?: string;
  targetId?: string;
  targetDarjiId?: string;
  targetName?: string;
  targetPhone?: string;
  targetAvatarUrl?: string;
  targetVehicleNumber?: string;
  targetRole?: string;
  targetArea?: string;
  user: {
    name?: string;
    phone: string;
    profileUrl?: string;
    avatarUrl?: string;
  } | null;
};
