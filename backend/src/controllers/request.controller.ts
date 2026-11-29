import { createHmac, timingSafeEqual } from "node:crypto";
import { v2 as cloudinary, type UploadApiResponse } from "cloudinary";
import type { Request, Response } from "express";
import multer from "multer";
import QRCode from "qrcode";
import { z } from "zod";
import { env } from "../env.js";
import { AppError } from "../middleware/error.js";
import { DeliveryBatchModel, DeliveryPartnerModel, DeliveryRequestModel, MeasurementVisitModel, OrderModel, PaymentModel, ReviewModel, TailoringRequestModel, TailorModel, TailorQuoteModel, UserModel, SettingModel, TransactionModel, DeliveryType, DeliveryRound, ensureDarjiCustomerId } from "../models.js";
import { reserveCouponUsage, validateCoupon } from "../services/coupon.service.js";
import { emitDeliveryEvent, latestDeliveryEventId, waitForDeliveryEvents } from "../delivery-events.js";
import { emitTailoringEvent, latestTailoringEventId, waitForTailoringEvents } from "../tailoring-events.js";
import { sendPushToUsers } from "../services/push.service.js";
import {
  sendNewRequestNotification,
  sendOrderCompletedNotification,
  sendOrderConfirmedNotification,
  sendOtpNotification,
  sendPickupAssignedNotification,
  sendQuoteReceivedNotification
} from "../services/notificationService.js";
import { emitToAdmins, emitToCustomer, emitToDeliveryPartner, emitToDeliveryPartners, emitToTailor, emitToTailors } from "../services/socket.service.js";
import { resolveOperationalAlert, upsertOperationalAlert } from "../services/operational-alert.service.js";
import { createMeasurementVisitForConfirmedRequest } from "../services/measurement-visit.service.js";
import { creditOrderEarning } from "../services/wallet.service.js";
import {
  addTaskToSilentBatch,
  assignBatchToPartnerFromTask,
  assignPendingTasksToPartner as assignPendingDeliveryTasksToPartner,
  deliveryServiceLevel,
  moveTaskToScheduledBatch,
  nextOpenBatchSlot,
  nextTwoBatchSlotsAfter
} from "../services/hybrid-delivery.service.js";
import { customerDeliveryCharge, deliveryModeFromUrgency, extractTailorShopPoint, geocodeAddress, instantDeliveryPayout, pointFrom, roadDistanceMeters } from "../services/delivery-pricing.service.js";
import { getPlatformFee, getSmallOrderFee, measurementVisitFee } from "@darji/shared";
import { checkServiceAvailability, getServiceAreaConfig } from "../services/service-area.service.js";
import { assertFreshDeliveryLocation } from "../services/delivery-location.service.js";
import { tailoringRequestCustomerFilter } from "../utils/customer-access.js";
import { hasHomeMeasurementRequest, mayStartTailoring } from "../utils/measurement-workflow.js";
import { mayDeleteOwnTailorQuote } from "../utils/quote-workflow.js";

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 20;

function assertDeliveryPartnerOnline(partner: { isAvailable?: boolean }) {
  if (!partner.isAvailable) {
    throw new AppError(400, "Go online before completing delivery actions");
  }
}

cloudinary.config({
  cloud_name: env.CLOUDINARY_CLOUD_NAME,
  api_key: env.CLOUDINARY_API_KEY,
  api_secret: env.CLOUDINARY_API_SECRET
});

export function getDeliveryRoundForTime(date: Date, rounds: Array<{ name: string; time: string }>) {
  const sortedRounds = [...rounds].sort((a, b) => {
    const [aH, aM] = a.time.split(":").map(Number);
    const [bH, bM] = b.time.split(":").map(Number);
    return aH * 60 + aM - (bH * 60 + bM);
  });

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour12: false,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric"
  });
  const parts = formatter.formatToParts(date);
  const getVal = (type: string) => {
    const part = parts.find((p) => p.type === type);
    return part ? Number(part.value) : 0;
  };

  const year = getVal("year");
  const month = getVal("month") - 1; // 0-indexed
  const day = getVal("day");
  let hours = getVal("hour");
  if (hours === 24) hours = 0;
  const minutes = getVal("minute");
  const minutesOfDay = hours * 60 + minutes;

  const createIstDate = (y: number, m: number, d: number, h: number, min: number) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const isoString = `${y}-${pad(m + 1)}-${pad(d)}T${pad(h)}:${pad(min)}:00+05:30`;
    return new Date(isoString);
  };

  for (const round of sortedRounds) {
    const [rH, rM] = round.time.split(":").map(Number);
    const roundMinutes = rH * 60 + rM;
    if (minutesOfDay < roundMinutes) {
      const roundAt = createIstDate(year, month, day, rH, rM);
      return { deliveryRound: round.name, roundAt };
    }
  }

  const firstRound = sortedRounds[0];
  const [rH, rM] = firstRound.time.split(":").map(Number);
  
  const todayIstMid = createIstDate(year, month, day, 12, 0);
  const nextDayIst = new Date(todayIstMid.getTime() + 24 * 60 * 60 * 1000);
  const nextParts = formatter.formatToParts(nextDayIst);
  const getNextVal = (type: string) => {
    const part = nextParts.find((p) => p.type === type);
    return part ? Number(part.value) : 0;
  };
  const nYear = getNextVal("year");
  const nMonth = getNextVal("month") - 1;
  const nDay = getNextVal("day");

  const roundAt = createIstDate(nYear, nMonth, nDay, rH, rM);
  return { deliveryRound: firstRound.name, roundAt };
}

const defaultDeliveryRounds = [
  { name: DeliveryRound.ONE_PM, time: "13:00" },
  { name: DeliveryRound.SIX_PM, time: "18:00" }
];

function istDateAt(date: Date, addDays: number, hour: number, minute = 0) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "numeric",
    day: "numeric"
  });
  const parts = formatter.formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const anchor = new Date(`${value("year")}-${String(value("month")).padStart(2, "0")}-${String(value("day")).padStart(2, "0")}T12:00:00+05:30`);
  anchor.setUTCDate(anchor.getUTCDate() + addDays);
  const nextParts = formatter.formatToParts(anchor);
  const nextValue = (type: string) => Number(nextParts.find((part) => part.type === type)?.value ?? 0);
  return new Date(`${nextValue("year")}-${String(nextValue("month")).padStart(2, "0")}-${String(nextValue("day")).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`);
}

function retryBatchForReason(reason: (typeof deliveryFailureReasons)[number], failedAt = new Date()) {
  if (reason === "Customer requested tomorrow") {
    return { action: "retry_scheduled", deliveryRound: DeliveryRound.ONE_PM, roundAt: istDateAt(failedAt, 1, 13) };
  }
  if (reason === "Customer requested later today") {
    return { action: "retry_scheduled", ...getDeliveryRoundForTime(failedAt, defaultDeliveryRounds) };
  }
  if (reason === "Customer not available" || reason === "Phone unreachable") {
    return { action: "retry_scheduled", ...getDeliveryRoundForTime(failedAt, defaultDeliveryRounds) };
  }
  if (reason === "Customer cancelled") {
    return { action: "cancelled", deliveryRound: undefined, roundAt: undefined };
  }
  return { action: "admin_review", deliveryRound: undefined, roundAt: undefined };
}

function nextSpecificDeliveryRound(round: string, from = new Date()) {
  const time = round === DeliveryRound.ONE_PM ? "13:00" : "18:00";
  return getDeliveryRoundForTime(from, [{ name: round, time }]);
}

function etaWindowForRound(roundAt?: Date) {
  if (!roundAt) return {};
  return {
    etaWindowStart: roundAt,
    etaWindowEnd: new Date(roundAt.getTime() + 2 * 60 * 60 * 1000)
  };
}

function routePositionFields(position = 1, total = 1) {
  return {
    routePosition: position,
    routeTotal: total
  };
}

async function refreshBatchRoutePositions(batchId?: string) {
  if (!batchId) return;
  const tasks = await DeliveryRequestModel.find({ batchId, taskStatus: { $ne: "cancelled" } }).sort({ roundAt: 1, acceptedAt: 1, createdAt: 1 });
  await Promise.all(tasks.map((task, index) =>
    DeliveryRequestModel.findByIdAndUpdate(task.id, routePositionFields(index + 1, tasks.length))
  ));
}

async function sendNewOrderScheduledNotification(partner: any, task: any) {
  if (!partner?.userId) return;
  await sendPushToUsers([partner.userId], {
    title: "New Order Scheduled",
    body: `${task.clothType ?? "Clothes"} has been added to your ${task.deliveryType === "DROP" ? "delivery" : "pickup"} batch.`,
    data: {
      type: "NEW_ORDER_SCHEDULED",
      taskId: task.id,
      orderId: task.orderId,
      screen: "activeOrder"
    },
    channelId: "delivery-orders-v2",
    categoryId: "DARJI_ORDER",
    sound: "ding.mp3",
    actions: ["View Order"]
  });
}

export function matchAddressToArea(address: string, areas: string[]): string {
  const normalizedAddress = address.toLowerCase();
  for (const area of areas) {
    if (normalizedAddress.includes(area.toLowerCase())) {
      return area;
    }
  }
  return "unassigned";
}

export async function assignPendingTasksToPartner(partner: any) {
  return assignPendingDeliveryTasksToPartner(partner);
}

export const uploadTailoringMedia = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: MAX_FILES,
    fileSize: VIDEO_MAX_BYTES
  }
}).array("media", MAX_FILES);

const tailoringMediaSchema = z.object({
  url: z.string().url(),
  publicId: z.string().min(1),
  resourceType: z.enum(["image", "video", "audio"]),
  bytes: z.number().int().positive(),
  format: z.string().optional(),
  originalName: z.string().optional()
});

const tailoringMeasurementSchema = z.object({
  label: z.string().trim().min(2).max(80),
  fields: z.record(z.string(), z.union([z.string().trim().max(40), z.number()])).default({}),
  imageUrl: z.string().url().optional().nullable()
});

const measurementVisitTimeSlots = [
  "08:00 AM - 10:00 AM",
  "10:00 AM - 12:00 PM",
  "12:00 PM - 02:00 PM",
  "02:00 PM - 04:00 PM",
  "04:00 PM - 06:00 PM",
  "06:00 PM - 08:00 PM",
  "08:00 PM - 10:00 PM"
] as const;
const measurementVisitSlotSchema = z.enum(measurementVisitTimeSlots);

const tailoringRequestItemInputSchema = z.object({
  description: z.string().trim().max(1000).default(""),
  gender: z.string().trim().min(2).max(40).optional(),
  clothType: z.string().trim().min(2).max(80),
  workType: z.string().trim().min(2).max(80),
  serviceCategory: z.string().trim().min(2).max(80).optional(),
  selectedWorkItems: z.array(z.string().trim().min(2).max(120)).max(20).default([]),
  otherWorkDescription: z.string().trim().max(1000).optional(),
  measurement: tailoringMeasurementSchema.optional(),
  measurementNotes: z.string().trim().max(1000).optional(),
  homeMeasurementBooked: z.boolean().default(false),
  preferredMeasurementSlot: measurementVisitSlotSchema.optional(),
  sampleProvided: z.boolean().default(false),
  media: z.array(tailoringMediaSchema).max(MAX_FILES).default([]),
  voiceNotes: z.array(tailoringMediaSchema).max(3).default([]),
  sampleMedia: z.array(tailoringMediaSchema).max(1).default([]),
  designMedia: z.array(tailoringMediaSchema).max(1).default([])
});

const createTailoringRequestSchema = tailoringRequestItemInputSchema.extend({
  customerId: z.string().trim().min(1).optional(),
  urgency: z.string().trim().min(2).max(80),
  pickupAddress: z.string().trim().min(8).max(500),
  pickupLocation: z.object({ lat: z.number(), lng: z.number() }).optional(),
  preferredMeasurementSlot: measurementVisitSlotSchema.optional(),
  items: z.array(tailoringRequestItemInputSchema).min(1).max(20).optional()
}).superRefine((input, context) => {
  const items = input.items?.length ? input.items : [input];
  const hasVisitWithoutSlot = items.some((item) => item.homeMeasurementBooked && !item.preferredMeasurementSlot && !input.preferredMeasurementSlot);
  if (hasVisitWithoutSlot) {
    context.addIssue({
      code: "custom",
      path: ["preferredMeasurementSlot"],
      message: "Select a measurement visit time slot"
    });
  }
  items.forEach((item, index) => {
    const pathPrefix: Array<string | number> = input.items?.length ? ["items", index] : [];
    if (item.description.trim().length < 10 && item.voiceNotes.length === 0) {
      context.addIssue({ code: "custom", path: [...pathPrefix, "description"], message: "Add a text description of at least 10 characters or a voice note" });
    }
    if (item.selectedWorkItems.includes("Copy Existing Garment") && (!item.sampleProvided || item.sampleMedia.length === 0)) {
      context.addIssue({ code: "custom", path: [...pathPrefix, "sampleMedia"], message: "Upload a photo of the existing garment to copy" });
    }
    if (item.selectedWorkItems.includes("Stitch from Reference / Design") && item.designMedia.length === 0) {
      context.addIssue({ code: "custom", path: [...pathPrefix, "designMedia"], message: "Upload the design or reference photo to stitch" });
    }
  });
});

const createTailorQuoteSchema = z.object({
  price: z.number().positive(),
  estimatedDays: z.number().int().min(1).max(6),
  estimatedHours: z.number().int().min(1).max(24).optional(),
  message: z.string().trim().max(500).optional()
});

const checkoutTailoringRequestSchema = z.object({
  quoteId: z.string().trim().min(1),
  paymentMethod: z.enum(["ONLINE", "COD", "UPI"]),
  deliveryFee: z.number().nonnegative().default(0),
  platformFee: z.number().nonnegative().default(0),
  smallOrderFee: z.number().nonnegative().default(0),
  homeMeasurementFee: z.number().nonnegative().default(0),
  preferredMeasurementSlot: measurementVisitSlotSchema.optional(),
  couponCode: z.string().trim().max(40).optional(),
  additionalItems: z.array(z.object({
    gender: z.string().trim().max(80).optional(),
    clothType: z.string().trim().max(120).optional(),
    workType: z.string().trim().max(120).optional(),
    description: z.string().trim().max(500).optional()
  })).max(10).default([]),
  adminQr: z.boolean().optional(),
  totalAmount: z.number().positive()
});

const verifyCheckoutSchema = z.object({
  razorpay_payment_id: z.string().trim().min(1),
  razorpay_order_id: z.string().trim().min(1),
  razorpay_signature: z.string().trim().min(1)
});

const cancelTailoringRequestSchema = z.object({
  reason: z.string().trim().max(300).optional()
});

const measurementBypassSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().trim().max(500).optional()
});

const cashCollectionSchema = z.object({
  collected: z.boolean().default(true)
});

const auditMediaSchema = z.object({
  stage: z.enum(["RECEIVED", "STITCHED"])
});

const updateTailoringWorkStatusSchema = z.object({
  status: z.enum(["WORKING", "READY"])
});

const updateDeliveryTaskSchema = z.object({
  status: z.enum(["picked_up", "delivered"])
});

const deliveryFailureReasons = [
  "Customer not available",
  "Customer requested later today",
  "Customer requested tomorrow",
  "Phone unreachable",
  "Wrong address",
  "Customer cancelled",
  "Other"
] as const;

const failDeliveryTaskSchema = z.object({
  reason: z.enum(deliveryFailureReasons),
  note: z.string().trim().max(500).optional()
});

const adminRetryNowSchema = z.object({
  roundAt: z.coerce.date().optional(),
  deliveryRound: z.string().trim().optional()
});

const deliveryTaskOtpSchema = z.object({
  stage: z.enum(["pickup", "drop"]),
  otp: z.string().trim().regex(/^\d{4}$/, "Enter the 4 digit OTP")
});

const deliveryTaskPhotosSchema = z.object({
  kind: z.enum(["cloth", "sample", "delivery"]),
  photos: z.array(z.object({
    url: z.string().url(),
    publicId: z.string().min(1),
    resourceType: z.enum(["image", "video"]),
    bytes: z.number().int().nonnegative(),
    format: z.string().optional(),
    originalName: z.string().optional()
  })).min(1, "Upload at least one photo").max(MAX_FILES)
});

function normalizeUrgency(urgency?: string) {
  const value = String(urgency ?? "").toLowerCase();
  if (value.includes("instant")) return "instant";
  if (value.includes("same day")) return "same_day";
  if (value.includes("express")) return "express";
  return "normal";
}

function urgencyWindow(urgency?: string) {
  const normalized = normalizeUrgency(urgency);
  if (normalized === "instant") return { mode: "hours" as const, min: 1, max: 24 };
  if (normalized === "same_day") return { mode: "days" as const, min: 1, max: 1 };
  if (normalized === "express") return { mode: "days" as const, min: 1, max: 2 };
  return { mode: "days" as const, min: 1, max: 4 };
}

function quoteEtaLabel(quote: { estimatedDays?: number | null; estimatedHours?: number | null }) {
  if (quote.estimatedHours && quote.estimatedHours > 0) {
    return `${quote.estimatedHours} hour(s)`;
  }
  return `${quote.estimatedDays ?? 1} day(s)`;
}

function tailoringItemsForRequest(request: any) {
  const items = Array.isArray(request.items) ? request.items : [];
  if (items.length) return items;
  return [
    {
      description: request.description,
      gender: request.gender,
      clothType: request.clothType,
      workType: request.workType,
      serviceCategory: request.serviceCategory,
      selectedWorkItems: request.selectedWorkItems ?? [],
      otherWorkDescription: request.otherWorkDescription,
      measurement: request.measurement,
      measurementNotes: request.measurementNotes,
      media: request.media ?? [],
      sampleProvided: request.sampleProvided,
      sampleMedia: request.sampleMedia ?? [],
      designMedia: request.designMedia ?? [],
      voiceNotes: request.voiceNotes ?? [],
      homeMeasurementBooked: request.homeMeasurementBooked
    }
  ];
}

function requestItemCount(request: any) {
  return Math.max(1, tailoringItemsForRequest(request).length);
}

function requestClothingLabel(request: any) {
  const count = requestItemCount(request);
  return count === 1 ? `${request.workType} requested for ${request.clothType}` : `New Order - ${count} Clothing Items`;
}

type RequestTimelineEvent = {
  status: string;
  description?: string;
  timestamp: Date | string;
  userId?: string;
  userName?: string;
};

function actorTimelineFields(req?: Request) {
  return req?.user ? { userId: req.user.id, userName: req.user.role } : { userName: "System" };
}

function mergeTimelineEvents(stored: unknown, derived: RequestTimelineEvent[]) {
  const storedEvents = (Array.isArray(stored) ? stored as RequestTimelineEvent[] : [])
    .filter((event) => event?.status && event?.timestamp && !Number.isNaN(new Date(event.timestamp).getTime()));
  const inferredEvents = derived.filter((event) => !storedEvents.some((storedEvent) =>
    String(storedEvent.status).toUpperCase() === String(event.status).toUpperCase()
    && Math.abs(new Date(storedEvent.timestamp).getTime() - new Date(event.timestamp).getTime()) < 5 * 60_000
  ));
  const events = [...storedEvents, ...inferredEvents]
    .sort((left, right) => new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime());
  const seen = new Set<string>();
  return events.filter((event) => {
    const timestamp = new Date(event.timestamp).toISOString();
    const key = `${String(event.status).toUpperCase()}|${timestamp}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function derivedDeliveryTimeline(task: Record<string, any>) {
  const events: RequestTimelineEvent[] = [];
  const add = (status: string, description: string, timestamp?: unknown, userName = "System (reconstructed)") => {
    if (!timestamp) return;
    const date = new Date(timestamp as string | number | Date);
    if (Number.isNaN(date.getTime())) return;
    events.push({ status, description, timestamp: date, userName });
  };
  add("TASK_CREATED", "Delivery task created", task.createdAt);
  add("PARTNERS_NOTIFIED", "Eligible delivery partners were notified", task.notificationSentAt);
  add("ACCEPTED", "Delivery partner accepted the task", task.acceptedAt);
  add("PICKUP_OTP_VERIFIED", "Pickup handoff OTP verified", task.pickupOtpVerifiedAt);
  add("PICKED_UP", task.type === "customer_to_tailor" ? "Clothes picked up from customer" : "Finished clothes picked up from tailor", task.pickedUpAt);
  add("DROP_OTP_VERIFIED", "Final handoff OTP verified", task.dropOtpVerifiedAt);
  add("COD_COLLECTED", "Cash on delivery collection confirmed", task.cashCollectedAt);
  for (const failure of Array.isArray(task.failureHistory) ? task.failureHistory : []) {
    add(String(failure.action ?? "DELIVERY_FAILED").toUpperCase(), failure.note ? `${failure.reason}: ${failure.note}` : String(failure.reason ?? "Delivery failure recorded"), failure.failedAt);
  }
  if (!task.failureHistory?.length) add("DELIVERY_FAILED", String(task.lastFailureReason ?? "Delivery failure recorded"), task.lastFailureAt);
  add("DELIVERED", "Delivery task completed", task.deliveredAt);
  if (task.taskStatus === "cancelled" && !task.deliveredAt) add("CANCELLED", task.lastFailureReason ? `Task cancelled: ${task.lastFailureReason}` : "Delivery task cancelled", task.lastFailureAt ?? task.updatedAt);
  return mergeTimelineEvents(task.timelineEvents, events);
}

function deliveryPayloadWithTimeline(input: unknown): Record<string, any> {
  const payload = typeof (input as { toJSON?: unknown })?.toJSON === "function"
    ? (input as { toJSON: () => Record<string, any> }).toJSON()
    : input as Record<string, any>;
  return { ...payload, timelineEvents: derivedDeliveryTimeline(payload) };
}

function derivedTailoringTimeline(request: Record<string, any>, selectedQuote?: Record<string, any> | null, milestones?: DeliveryMilestones) {
  const events: RequestTimelineEvent[] = [];
  const add = (status: string, description: string, timestamp?: unknown, userName = "System (reconstructed)") => {
    if (!timestamp) return;
    const date = new Date(timestamp as string | number | Date);
    if (Number.isNaN(date.getTime())) return;
    events.push({ status, description, timestamp: date, userName });
  };
  add("REQUEST_CREATED", "Tailoring request created", request.createdAt);
  if (selectedQuote) add("QUOTE_SELECTED", "Customer selected a tailor quote", selectedQuote.updatedAt ?? selectedQuote.createdAt);
  add(request.paymentStatus === "PAID" ? "PAYMENT_CONFIRMED" : "ORDER_CONFIRMED", request.paymentStatus === "PAID" ? "Payment confirmed and order placed" : "Order confirmed", request.confirmedAt);
  add("PICKED_UP_FROM_CUSTOMER", "Clothes picked up from customer", milestones?.customerToTailor?.pickedUpAt);
  add("RECEIVED_BY_TAILOR", "Clothes delivered to tailor", milestones?.customerToTailor?.deliveredAt);
  if (request.workStatus === "WORKING") add("STITCHING_STARTED", "Tailor started stitching", request.updatedAt);
  if (request.workStatus === "READY") add("READY_FOR_DELIVERY", "Tailoring completed and clothes marked ready", request.updatedAt);
  add("OUT_FOR_DELIVERY", "Finished clothes picked up from tailor", milestones?.tailorToCustomer?.pickedUpAt);
  add("COMPLETED", "Finished clothes delivered to customer", milestones?.tailorToCustomer?.deliveredAt);
  add("CANCELLED", request.cancellationReason ? `Request cancelled: ${request.cancellationReason}` : "Tailoring request cancelled", request.cancelledAt);
  return mergeTimelineEvents(request.timelineEvents, events);
}

function taskOtp(taskId: string, stage: "pickup" | "drop"): string {
  const digest = createHmac("sha256", env.JWT_ACCESS_SECRET).update(`delivery:${taskId}:${stage}`).digest();
  const otp = String(digest.readUInt32BE(0) % 10000).padStart(4, "0");
  if (stage === "drop" && otp === taskOtp(taskId, "pickup")) return String((Number(otp) + 1) % 10000).padStart(4, "0");
  return otp;
}

function deliveryTaskOtp(task: any, stage: "pickup" | "drop"): string {
  const override = stage === "pickup" ? task.pickupOtpOverride : task.dropOtpOverride;
  return typeof override === "string" && /^\d{4}$/.test(override) ? override : taskOtp(task.id, stage);
}

function otpMatches(actual: string, expected: string) {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function assertRazorpayConfigured() {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new AppError(503, "Razorpay is not configured on the backend");
  }
}

async function createRazorpayOrder(input: { amount: number; receipt: string; notes: Record<string, string> }) {
  assertRazorpayConfigured();
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      amount: Math.round(input.amount * 100),
      currency: "INR",
      receipt: input.receipt,
      notes: input.notes
    })
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AppError(502, `Razorpay order creation failed${body ? `: ${body}` : ""}`);
  }
  return response.json() as Promise<{ id: string; amount: number; currency: string; receipt: string; status: string }>;
}

async function fetchRazorpayOrderPayments(orderId: string) {
  assertRazorpayConfigured();
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, {
    headers: {
      Authorization: `Basic ${token}`
    }
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AppError(502, `Razorpay payment status check failed${body ? `: ${body}` : ""}`);
  }
  return response.json() as Promise<{ items?: Array<{ id: string; order_id?: string; status?: string; captured?: boolean; amount?: number; currency?: string }> }>;
}

function razorpayErrorDescription(body: string) {
  try {
    const parsed = JSON.parse(body) as { error?: { description?: string } };
    return parsed.error?.description?.trim() || "Razorpay rejected the request";
  } catch {
    return body.trim() || "Razorpay rejected the request";
  }
}

async function createRazorpayPaymentLink(input: { amount: number; requestId: string; description: string }) {
  assertRazorpayConfigured();
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const expireBy = Math.floor(Date.now() / 1000) + 2 * 60 * 60;
  const response = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: { Authorization: `Basic ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      upi_link: true,
      amount: Math.round(input.amount * 100),
      currency: "INR",
      accept_partial: false,
      reference_id: `${input.requestId.slice(0, 27)}-${Date.now().toString(36)}`.slice(0, 40),
      description: input.description,
      expire_by: expireBy,
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: { requestId: input.requestId, source: "admin_assisted_order" }
    })
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AppError(502, `Razorpay payment link could not be created: ${razorpayErrorDescription(body)}`);
  }
  const paymentLink = await response.json() as { id: string; short_url: string; amount: number; currency: string; status: string; expire_by?: number };
  if (!paymentLink.id || !paymentLink.short_url) {
    throw new AppError(502, "Razorpay created an incomplete payment link. Please try again.");
  }
  const imageUrl = await QRCode.toDataURL(paymentLink.short_url, { width: 640, margin: 2, errorCorrectionLevel: "M" });
  return { ...paymentLink, imageUrl };
}

async function fetchRazorpayPaymentLink(paymentLinkId: string) {
  assertRazorpayConfigured();
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1/payment_links/${encodeURIComponent(paymentLinkId)}`, {
    headers: { Authorization: `Basic ${token}` }
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AppError(502, `Razorpay payment status check failed: ${razorpayErrorDescription(body)}`);
  }
  return response.json() as Promise<{
    id: string;
    status?: string;
    amount?: number;
    currency?: string;
    payments?: Array<{ payment_id?: string; status?: string; amount?: number; method?: string }>;
  }>;
}

async function fetchRazorpayQrPayments(qrId: string) {
  assertRazorpayConfigured();
  const token = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(qrId)}/payments`, {
    headers: { Authorization: `Basic ${token}` }
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new AppError(502, `Razorpay QR payment status check failed${body ? `: ${body}` : ""}`);
  }
  return response.json() as Promise<{ items?: Array<{ id: string; status?: string; captured?: boolean; amount?: number; currency?: string }> }>;
}

async function findSelectedQuote(requestId: string, selectedQuoteId?: string | null) {
  if (selectedQuoteId) {
    const selected = await TailorQuoteModel.findById(selectedQuoteId);
    if (selected) return selected;
  }
  return TailorQuoteModel.findOne({ requestId, status: { $in: ["RESERVED", "ACCEPTED"] } }).sort({ updatedAt: -1, createdAt: -1 });
}

async function hydrateTailorQuote(quoteInput: unknown) {
  const quote =
    typeof (quoteInput as { toJSON?: unknown })?.toJSON === "function"
      ? (quoteInput as { toJSON: () => Record<string, unknown> }).toJSON()
      : (quoteInput as Record<string, unknown>);
  if (!quote) return null;

  const tailor = await TailorModel.findById(quote.tailorId);
  const [user, tailorOrders] = tailor
    ? await Promise.all([
        UserModel.findById(tailor.userId).select("name phone role profileUrl avatarUrl"),
        OrderModel.find({ tailorId: tailor.id }).select("_id").lean()
      ])
    : [null, []];
  const orderIds = tailorOrders.map((order) => String(order._id));
  const [ratingSummary, requestForEstimate] = await Promise.all([
    orderIds.length
      ? ReviewModel.aggregate<{ _id: null; averageRating: number; ratingCount: number }>([
        { $match: { kind: "tailor", orderId: { $in: orderIds } } },
        { $group: { _id: null, averageRating: { $avg: "$rating" }, ratingCount: { $sum: 1 } } }
      ]).then((items) => items[0])
      : undefined,
    TailoringRequestModel.findById(String(quote.requestId)).select("urgency pickupLocation pickupAddress selectedQuoteId deliveryFee customerToTailorDistanceMeters totalChargeableDistanceMeters deliveryFeeLockedAt")
  ]);
  const quoteDeliveryMode = deliveryModeFromUrgency(String(requestForEstimate?.urgency ?? ""));
  const fixedDeliveryFee = customerDeliveryCharge(quoteDeliveryMode, 0).deliveryFee;
  const isLockedSelection = String(requestForEstimate?.selectedQuoteId ?? "") === String(quote.id ?? quote._id)
    && requestForEstimate?.deliveryFeeLockedAt
    && Number(requestForEstimate.deliveryFee) === fixedDeliveryFee;
  let deliveryEstimate;
  if (isLockedSelection) {
    deliveryEstimate = {
      oneWayDistanceMeters: Number(requestForEstimate?.customerToTailorDistanceMeters ?? 0),
      totalChargeableDistanceMeters: Number(requestForEstimate?.totalChargeableDistanceMeters ?? 0),
      deliveryFee: Number(requestForEstimate?.deliveryFee ?? 0)
    };
  } else {
    const quoteTailor = tailor?.toJSON() as Record<string, unknown> | undefined;
    const quotePoints = await customerAndTailorPoints(requestForEstimate ?? {}, quoteTailor);
    deliveryEstimate = customerDeliveryCharge(
      quoteDeliveryMode,
      quotePoints.customerPoint && quotePoints.tailorPoint
        ? await roadDistanceMeters(quotePoints.customerPoint, quotePoints.tailorPoint)
        : 0
    );
  }
  return {
    ...quote,
    deliveryEstimate: {
      deliveryMode: quoteDeliveryMode,
      ...deliveryEstimate
    },
    tailor: tailor
      ? {
          ...tailor.toJSON(),
          rating: ratingSummary ? Number(ratingSummary.averageRating.toFixed(1)) : Number(tailor.rating ?? 0),
          ratingCount: ratingSummary?.ratingCount ?? 0,
          user: user ? { ...user.toJSON(), profileUrl: user.get("profileUrl") || (tailor.verification as any)?.idVerification?.facePhotoUrl || user.get("avatarUrl"), avatarUrl: user.get("profileUrl") || (tailor.verification as any)?.idVerification?.facePhotoUrl || user.get("avatarUrl") } : undefined
        }
      : null
  };
}

async function verifiedDropDeliveryPartnerForRequest(requestId: string) {
  const task = await DeliveryRequestModel.findOne({
    orderId: requestId,
    type: "tailor_to_customer",
    assignedDeliveryPartnerId: { $exists: true, $ne: null },
    pickupOtpVerifiedAt: { $exists: true, $ne: null }
  }).sort({ pickupOtpVerifiedAt: -1, updatedAt: -1 });
  if (!task?.assignedDeliveryPartnerId) return null;

  const partner = await DeliveryPartnerModel.findById(task.assignedDeliveryPartnerId);
  if (!partner) return null;
  const user = await UserModel.findById(partner.userId).select("name phone role profileUrl avatarUrl");
  const profileUrl = user?.get("profileUrl") || (partner.verification as any)?.identity?.facePhotoUrl || user?.get("avatarUrl");
  return {
    ...partner.toJSON(),
    user: user ? { ...user.toJSON(), profileUrl, avatarUrl: profileUrl } : undefined,
    stitchedPickupVerifiedAt: task.pickupOtpVerifiedAt,
    deliveryTaskId: task.id
  };
}

type DeliveryMilestone = {
  taskStatus: string;
  etaWindowStart?: Date;
  etaWindowEnd?: Date;
  pickedUpAt?: Date;
  deliveredAt?: Date;
};

type DeliveryMilestones = {
  customerToTailor?: DeliveryMilestone;
  tailorToCustomer?: DeliveryMilestone;
};

async function deliveryMilestonesForRequests(requestIds: string[]) {
  const milestones = new Map<string, DeliveryMilestones>();
  if (!requestIds.length) return milestones;
  const tasks = await DeliveryRequestModel.find({
    orderId: { $in: requestIds },
    type: { $in: ["customer_to_tailor", "tailor_to_customer"] }
  }).select("orderId type taskStatus etaWindowStart etaWindowEnd pickedUpAt deliveredAt");
  for (const task of tasks) {
    const requestId = String(task.orderId);
    const requestMilestones = milestones.get(requestId) ?? {};
    const milestone = {
      taskStatus: task.taskStatus,
      etaWindowStart: task.etaWindowStart ?? undefined,
      etaWindowEnd: task.etaWindowEnd ?? undefined,
      pickedUpAt: task.pickedUpAt ?? undefined,
      deliveredAt: task.deliveredAt ?? undefined
    };
    if (task.type === "customer_to_tailor") requestMilestones.customerToTailor = milestone;
    if (task.type === "tailor_to_customer") requestMilestones.tailorToCustomer = milestone;
    milestones.set(requestId, requestMilestones);
  }
  return milestones;
}

async function hydrateTailoringRequest(requestInput: unknown, tailorUserId?: string, deliveryMilestones?: DeliveryMilestones) {
  const request =
    typeof (requestInput as { toJSON?: unknown })?.toJSON === "function"
      ? (requestInput as { toJSON: () => Record<string, unknown> }).toJSON()
      : (requestInput as Record<string, unknown>);
  if (!request) return null;

  const requestId = String(request.id ?? request._id);
  const [customer, tailor, deliveryPartner] = await Promise.all([
    UserModel.findById(request.customerId).select("name customerName phone email role darjiCustomerId profileUrl avatarUrl avatarUri customerAvatarUrl customerAvatarUri"),
    tailorUserId ? TailorModel.findOne({ userId: tailorUserId }) : null,
    verifiedDropDeliveryPartnerForRequest(requestId)
  ]);
  const ownQuote = tailor ? await TailorQuoteModel.findOne({ requestId: String(request.id ?? request._id), tailorId: tailor.id }) : null;
  const selectedQuoteDoc = await findSelectedQuote(String(request.id ?? request._id), typeof request.selectedQuoteId === "string" ? request.selectedQuoteId : undefined);
  const quoteCount = await TailorQuoteModel.countDocuments({ requestId: String(request.id ?? request._id) });
  const reviews = await ReviewModel.find({ orderId: String(request.id ?? request._id) }).sort({ createdAt: -1 });
  const reviewByKind = new Map(reviews.map((review) => [String(review.kind), review]));
  const tailorReview = reviewByKind.get("tailor");
  const deliveryReview = reviewByKind.get("delivery");
  const selectedQuoteJson = selectedQuoteDoc
    ? (typeof selectedQuoteDoc.toJSON === "function" ? selectedQuoteDoc.toJSON() : selectedQuoteDoc as unknown as Record<string, any>)
    : null;

  return {
    ...request,
    timelineEvents: derivedTailoringTimeline(request, selectedQuoteJson, deliveryMilestones),
    ...(deliveryMilestones ? { deliveryMilestones } : {}),
    customer: customer ? {
      ...customer.toJSON(),
      name: customer.customerName || customer.name,
      profileUrl: customer.profileUrl || customer.customerAvatarUri || customer.customerAvatarUrl || customer.avatarUri || customer.avatarUrl,
      avatarUrl: customer.profileUrl || customer.customerAvatarUri || customer.customerAvatarUrl || customer.avatarUri || customer.avatarUrl
    } : null,
    ownQuote: ownQuote?.toJSON() ?? null,
    deliveryPartner,

    selectedQuote: selectedQuoteDoc ? await hydrateTailorQuote(selectedQuoteDoc) : null,
    quoteCount,
    tailorRating: tailorReview?.rating,
    tailorReview: tailorReview?.comment,
    tailorRatingSubmittedAt: tailorReview?.createdAt,
    deliveryRating: deliveryReview?.rating,
    deliveryReview: deliveryReview?.comment,
    deliveryRatingSubmittedAt: deliveryReview?.createdAt
  };
}

function tailorDropAddress(tailor: Record<string, unknown> | null | undefined) {
  if (!tailor) return "Tailor address pending";
  const verification = tailor.verification as Record<string, any> | undefined;
  const verificationDraft = tailor.verificationDraft as Record<string, any> | undefined;

  const vShopAddress = verification?.shop?.shopAddress
    || (verification?.shop ? [verification.shop.shopAddressLine, verification.shop.shopArea, verification.shop.shopCity, verification.shop.shopState, verification.shop.shopPincode].filter(Boolean).join(", ") : undefined);

  const draftShopAddress = verificationDraft?.shop?.shopAddress
    || (verificationDraft?.shop ? [verificationDraft.shop.shopAddressLine, verificationDraft.shop.shopArea, verificationDraft.shop.shopCity, verificationDraft.shop.shopState, verificationDraft.shop.shopPincode].filter(Boolean).join(", ") : undefined);

  return (
    vShopAddress ||
    draftShopAddress ||
    String(tailor.shopName ?? "Tailor address pending")
  );
}

async function deliveryTaskEstimatedEarnings(
  request: { deliveryFee?: number | null; urgency?: string | null; customerToTailorDistanceMeters?: number | null },
  _type: "customer_to_tailor" | "tailor_to_customer"
) {
  const mode = deliveryModeFromUrgency(request.urgency);
  if (mode === "INSTANT") return instantDeliveryPayout(Number(request.customerToTailorDistanceMeters ?? 0));
  return 0;
}

async function customerAndTailorPoints(
  request: { pickupLocation?: unknown; pickupAddress?: string | null },
  tailor: Record<string, unknown> | null | undefined
) {
  const [customerPoint, tailorPoint] = await Promise.all([
    pointFrom(request.pickupLocation) ?? geocodeAddress(request.pickupAddress),
    extractTailorShopPoint(tailor) ?? geocodeAddress(tailorDropAddress(tailor))
  ]);
  return { customerPoint, tailorPoint };
}

async function createDeliveryRequestForTailoringRequest(requestId: string, type: "customer_to_tailor" | "tailor_to_customer", acceptedTailorId?: string) {
  const request = await TailoringRequestModel.findById(requestId);
  if (!request) return null;
  if (request.status !== "TAILOR_SELECTED") return null;
  if (type === "tailor_to_customer" && request.workStatus !== "READY") return null;

  const acceptedQuote = acceptedTailorId
    ? await TailorQuoteModel.findOne({ requestId: request.id, tailorId: acceptedTailorId, status: "ACCEPTED" })
    : await TailorQuoteModel.findOne({ requestId: request.id, status: "ACCEPTED" });
  if (!acceptedQuote) return null;

  const [tailor, customer] = await Promise.all([
    TailorModel.findById(acceptedQuote.tailorId),
    UserModel.findById(request.customerId).select("name phone role")
  ]);
  if (!tailor) return null;

  const tailorUser = await UserModel.findById(tailor.userId).select("name phone role");
  const tailorJson = tailor.toJSON() as Record<string, unknown>;
  const customerAddress = request.pickupAddress;
  const tailorAddress = tailorDropAddress(tailorJson);
  const pickupAddress = type === "customer_to_tailor" ? customerAddress : tailorAddress;
  const dropAddress = type === "customer_to_tailor" ? tailorAddress : customerAddress;
  const { customerPoint, tailorPoint } = await customerAndTailorPoints(request, tailorJson);
  const pickupLocation = type === "customer_to_tailor" ? customerPoint : tailorPoint;
  const dropLocation = type === "customer_to_tailor" ? tailorPoint : customerPoint;
  const distanceMeters = Number(request.customerToTailorDistanceMeters ?? await roadDistanceMeters(customerPoint, tailorPoint));
  const estimatedEarnings = await deliveryTaskEstimatedEarnings(request, type);
  const cashCollectionRequired = type === "tailor_to_customer" && request.paymentMethod === "COD";
  const serviceLevel = deliveryServiceLevel(request.urgency);

  const activePartners = await DeliveryPartnerModel.find({ assignedArea: { $ne: "unassigned" } }).select("assignedArea");
  const areas = activePartners.map((p) => p.assignedArea).filter((a): a is string => typeof a === "string");
  const assignedArea = matchAddressToArea(customerAddress, areas);

  const deliveryType: DeliveryType = type === "customer_to_tailor" ? DeliveryType.PICKUP : DeliveryType.DROP;
  const slot = serviceLevel === "INSTANT"
    ? { deliveryRound: DeliveryRound.ONE_PM, roundAt: new Date() }
    : await nextOpenBatchSlot(deliveryType);
  const { deliveryRound, roundAt } = slot;

  const availablePartnersQuery: Record<string, any> = {
    isAvailable: true,
    verificationStatus: "VERIFIED"
  };

  const taskStatus = "pending";
  let batchId = "";
  const items = tailoringItemsForRequest(request);
  const itemCount = requestItemCount(request);
  const deliveryClothType = itemCount === 1 ? request.clothType : `${itemCount} clothing items`;
  const deliveryWorkType = itemCount === 1 ? request.workType : "Multi-cloth order";
  const sampleMedia = items.flatMap((item: any) => item.sampleProvided ? item.sampleMedia ?? [] : []);
  const sampleProvided = sampleMedia.length > 0 || items.some((item: any) => item.sampleProvided);

  let deliveryRequest = await DeliveryRequestModel.findOne({ orderId: request._id, type });
  try {
    if (!deliveryRequest) {
      deliveryRequest = await DeliveryRequestModel.create({
        orderId: request._id,
        tailorId: tailor._id,
        customerId: request.customerId,
        type,
        deliveryType,
        serviceLevel,
        deliveryRound,
        roundAt,
        assignedArea,
        batchId,
        assignedDeliveryPartnerId: undefined,
        assignedDeliveryBoyId: undefined,
        taskStatus,
        shift: deliveryRound === "ONE_PM" ? "morning" : "evening",
        distanceMeters,
        estimatedDistanceKm: Number((distanceMeters / 1000).toFixed(2)),
        estimatedEarnings,
        estimatedPayout: estimatedEarnings,
        pickupAddress,
        dropAddress,
        pickupLocation,
        dropLocation,
        customerName: customer?.name,
        customerPhone: customer?.phone,
        tailorName: tailor.shopName,
        tailorPhone: tailorUser?.phone,
        clothType: deliveryClothType,
        workType: deliveryWorkType,
        itemCount,
        paymentMethod: request.paymentMethod,
        paymentStatus: request.paymentStatus,
        totalAmount: request.totalAmount,
        cashCollectionRequired,
        cashCollected: false,
        sampleProvided,
        sampleMedia,
        acceptedAt: undefined,
        deadlineAt: undefined,
        timelineEvents: [{
          status: "TASK_CREATED",
          description: type === "customer_to_tailor" ? "Customer pickup task created" : "Final customer delivery task created",
          timestamp: new Date(),
          userName: "System"
        }]
      });
    } else {
      deliveryRequest = await DeliveryRequestModel.findByIdAndUpdate(
        deliveryRequest._id,
        {
          $set: {
            deliveryType,
            serviceLevel,
            deliveryRound,
            roundAt,
            assignedArea,
            batchId,
            taskStatus,
            shift: deliveryRound === "ONE_PM" ? "morning" : "evening",
            distanceMeters,
            estimatedDistanceKm: Number((distanceMeters / 1000).toFixed(2)),
            estimatedEarnings,
            estimatedPayout: estimatedEarnings,
            pickupAddress,
            dropAddress,
            pickupLocation,
            dropLocation,
            paymentMethod: request.paymentMethod,
            paymentStatus: request.paymentStatus,
            totalAmount: request.totalAmount,
            cashCollectionRequired,
            itemCount,
            sampleProvided,
            sampleMedia
          },
          $unset: {
            assignedDeliveryPartnerId: 1,
            assignedDeliveryBoyId: 1,
            acceptedAt: 1,
            deadlineAt: 1
          }
        },
        { returnDocument: "after" }
      );
    }
  } catch (error) {
    const raced = await DeliveryRequestModel.findOne({ orderId: request._id, type });
    if (raced) deliveryRequest = raced;
    else throw error;
  }
  if (!deliveryRequest) return null;

  if (serviceLevel !== "INSTANT") {
    await addTaskToSilentBatch(deliveryRequest, serviceLevel);
    const updatedDelivery = await DeliveryRequestModel.findById(deliveryRequest._id);
    if (!updatedDelivery) return null;
    await TailoringRequestModel.findByIdAndUpdate(request._id, {
      orderStatus: type === "customer_to_tailor" ? "pickup_started" : "out_for_delivery",
      deliveryType,
      deliveryRound: updatedDelivery.deliveryRound,
      batchId: updatedDelivery.batchId,
      assignedDeliveryBoyId: updatedDelivery.assignedDeliveryBoyId
    });
    return updatedDelivery;
  }

  await TailoringRequestModel.findByIdAndUpdate(request._id, {
    deliveryType,
    deliveryRound,
    $unset: { batchId: 1, assignedDeliveryBoyId: 1 }
  });

  const notificationClaim = await DeliveryRequestModel.findOneAndUpdate(
    { _id: deliveryRequest._id, notificationSentAt: { $exists: false } },
    { notificationSentAt: new Date() },
    { returnDocument: "after" }
  );
  if (notificationClaim) {
    const deliveryPayload = notificationClaim.toJSON();
    emitDeliveryEvent({ type: "DELIVERY_REQUEST_CREATED", requestId: notificationClaim._id });

    const availablePartners = await DeliveryPartnerModel.find(availablePartnersQuery).select("userId");
    for (const partner of availablePartners) {
      emitToDeliveryPartner(partner.id, "delivery:task_created", deliveryPayload);
    }
    await Promise.all(availablePartners.map((partner) => sendPickupAssignedNotification({
      userId: partner.userId,
      title: type === "customer_to_tailor" ? "Instant Pickup Request" : "Instant Drop Request",
      body: `${deliveryClothType}: ${pickupAddress} to ${dropAddress}. ${request.paymentMethod === "COD" ? "COD on final delivery." : "Paid online."} Earnings Rs.${estimatedEarnings.toFixed(0)}.`,
      data: {
        type: "INSTANT_DELIVERY_REQUEST",
        serviceLevel,
        deliveryType,
        taskType: type,
        taskId: notificationClaim._id,
        pickupId: notificationClaim._id,
        orderId: request._id,
        requestKind: "SINGLE",
        clothType: deliveryClothType,
        workType: deliveryWorkType,
        pickupAddress,
        dropAddress,
        expectedEarnings: `Rs ${estimatedEarnings.toFixed(0)}`,
        screen: "pickupDetails"
      }
    })));
  }

  return deliveryRequest;
}

async function finalizeTailoringRequestConfirmation(
  requestId: string,
  quoteId: string,
  paymentMethod: "ONLINE" | "COD" | "UPI",
  paymentStatus: "PENDING" | "PAID",
  breakdown?: {
    deliveryFee: number;
    deliveryMode?: string;
    customerToTailorDistanceMeters?: number;
    totalChargeableDistanceMeters?: number;
    platformFee: number;
    smallOrderFee?: number;
    homeMeasurementFee: number;
    totalAmount: number;
    additionalItems?: unknown[];
    couponCode?: string;
    discountAmount?: number;
  }
) {
  const request = await TailoringRequestModel.findById(requestId);
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status === "CANCELLED") throw new AppError(409, "Cancelled requests cannot be confirmed");

  const quote = await TailorQuoteModel.findOne({ _id: quoteId, requestId: request.id });
  if (!quote) throw new AppError(404, "Quote not found");
  const itemCount = requestItemCount(request);
  await TailorQuoteModel.updateMany({ requestId: request.id, _id: { $ne: quote.id } }, { status: "EXPIRED" });
  await TailorQuoteModel.findByIdAndUpdate(quote.id, { status: "ACCEPTED" });

  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(
    request.id,
    {
      status: "TAILOR_SELECTED",
      workStatus: "ACCEPTED",
      selectedQuoteId: quote.id,
      paymentMethod,
      paymentStatus,
      quoteAmount: Number(quote.price),
      deliveryFee: breakdown?.deliveryFee ?? request.deliveryFee ?? 0,
      deliveryMode: breakdown?.deliveryMode ?? request.deliveryMode ?? deliveryModeFromUrgency(request.urgency),
      customerToTailorDistanceMeters: breakdown?.customerToTailorDistanceMeters ?? request.customerToTailorDistanceMeters,
      totalChargeableDistanceMeters: breakdown?.totalChargeableDistanceMeters ?? request.totalChargeableDistanceMeters,
      deliveryFeeLockedAt: request.deliveryFeeLockedAt ?? new Date(),
      platformFee: breakdown?.platformFee ?? request.platformFee ?? 0,
      smallOrderFee: breakdown?.smallOrderFee ?? request.smallOrderFee ?? 0,
      homeMeasurementFee: breakdown?.homeMeasurementFee ?? request.homeMeasurementFee ?? 0,
      couponCode: breakdown?.couponCode ?? request.couponCode,
      discountAmount: breakdown?.discountAmount ?? request.discountAmount ?? 0,
      itemCount,
      ...(breakdown?.additionalItems ? { additionalItems: breakdown.additionalItems } : {}),
      totalAmount: breakdown?.totalAmount ?? request.totalAmount ?? quote.price,
      orderStatus: "tailor_accepted",
      confirmedAt: new Date(),
      $push: {
        timelineEvents: {
          status: paymentStatus === "PAID" ? "PAYMENT_CONFIRMED" : "ORDER_CONFIRMED",
          description: paymentStatus === "PAID" ? "Payment confirmed and tailor selected" : "Order confirmed and tailor selected",
          timestamp: new Date(),
          userName: "System"
        }
      }
    },
    { returnDocument: "after" }
  );
  if (!updatedRequest) throw new AppError(404, "Tailoring request not found");

  emitTailoringEvent({ type: "QUOTE_ACCEPTED", requestId: request.id, quoteId: quote.id, tailorId: quote.tailorId });
  emitToTailors("tailoring:request_closed", { requestId: request.id, acceptedTailorId: quote.tailorId });
  const hydratedRequest = await hydrateTailoringRequest(updatedRequest);
  const acceptedTailor = await hydrateTailorQuote(await TailorQuoteModel.findById(quote.id));
  emitToTailor(quote.tailorId, "tailoring:quote_accepted", {
    requestId: request.id,
    quoteId: quote.id,
    request: hydratedRequest
  });
  emitToCustomer(request.customerId, "customer:order_status_updated", {
    requestId: request.id,
    status: "TAILOR_ACCEPTED",
    request: hydratedRequest
  });

  // The order is committed at this point. Push delivery, visit creation, and
  // delivery-task setup must not hold the checkout response past the app's timeout.
  void (async () => {
    try {
      const acceptedTailorProfile = await TailorModel.findById(quote.tailorId).select("userId");
      await Promise.all([
        acceptedTailorProfile?.userId
          ? sendOrderConfirmedNotification({
              userId: acceptedTailorProfile.userId,
              title: "Price accepted",
              body: `The customer confirmed your price for ${requestItemCount(request) === 1 ? request.clothType : `${requestItemCount(request)} clothing items`}.`,
              data: {
                type: "ORDER_CONFIRMED",
                requestId: request.id,
                orderId: request.id,
                quoteId: quote.id,
                screen: "requestDetails"
              }
            })
          : Promise.resolve(),
        sendPushToUsers([request.customerId], {
          title: paymentStatus === "PAID" ? "Payment received" : "Order confirmed",
          body: `Your order has been confirmed with ${(acceptedTailor as { tailor?: { shopName?: string } } | null)?.tailor?.shopName ?? "Darji Tailor"}.`,
          data: {
            type: paymentStatus === "PAID" ? "PAYMENT_SUCCESS" : "TAILOR_ACCEPTED",
            requestId: request.id,
            quoteId: quote.id,
            screen: "trackOrder"
          },
          channelId: "customer-orders-v2",
          categoryId: "DARJI_ORDER",
          sound: "ding.mp3",
          actions: ["View Order"]
        }),
        createMeasurementVisitForConfirmedRequest(request.id, quote.id),
        createDeliveryRequestForTailoringRequest(request.id, "customer_to_tailor", quote.tailorId)
      ]);
    } catch (error) {
      console.error("[checkout] post-confirmation side effects failed", {
        requestId: request.id,
        quoteId: quote.id,
        error
      });
    }
  })();

  return {
    request: hydratedRequest,
    quote: acceptedTailor,
    deliveryRequest: null
  };
}

async function cancelTailoringRequestAndTasks(requestId: string, reason?: string, actor?: { userId?: string; userName?: string }) {
  const request = await TailoringRequestModel.findById(requestId);
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status === "CANCELLED") return request;

  const deliveryTasks = await DeliveryRequestModel.find({ orderId: request.id });
  const customerToTailorTask = deliveryTasks.find((task) => task.type === "customer_to_tailor");
  const reachedTailor = Boolean(
    customerToTailorTask?.dropOtpVerifiedAt ||
    customerToTailorTask?.deliveredAt ||
    customerToTailorTask?.taskStatus === "delivered" ||
    ["received_by_tailor", "ready_for_delivery", "out_for_delivery", "completed"].includes(String(request.orderStatus ?? ""))
  );
  if (reachedTailor) {
    throw new AppError(409, "This order can no longer be cancelled after tailor handover");
  }

  const pickedUp = Boolean(
    customerToTailorTask?.pickupOtpVerifiedAt ||
    customerToTailorTask?.pickedUpAt ||
    customerToTailorTask?.taskStatus === "picked_up" ||
    String(request.orderStatus ?? "") === "picked_up_from_customer"
  );
  const cancellationFee = pickedUp ? Number(request.deliveryFee ?? 0) : 0;

  const updated = await TailoringRequestModel.findByIdAndUpdate(
    request.id,
    {
      status: "CANCELLED",
      orderStatus: "cancelled",
      cancelledAt: new Date(),
      cancellationFee,
      cancellationReason: reason,
      $push: { timelineEvents: { status: "CANCELLED", description: reason ? `Request cancelled: ${reason}` : "Tailoring request cancelled", timestamp: new Date(), ...(actor ?? { userName: "System" }) } }
    },
    { returnDocument: "after" }
  );
  await TailorQuoteModel.updateMany({ requestId: request.id, status: { $in: ["RESERVED", "ACCEPTED"] } }, { status: "REJECTED" });
  const cancelledVisit = await MeasurementVisitModel.findOneAndUpdate(
    {
      requestId: request.id,
      status: { $in: ["OFFERED_TO_STITCHING_TAILOR", "POOL", "ACCEPTED", "IN_PROGRESS"] }
    },
    {
      $set: { status: "CANCELLED", cancelledAt: new Date() }
    },
    { returnDocument: "after" }
  );
  if (cancelledVisit) {
    await resolveOperationalAlert(`MEASUREMENT_VISIT_UNASSIGNED:${cancelledVisit.id}`);
  }
  const tasks = deliveryTasks.filter((task) => ["pending", "accepted", "picked_up"].includes(String(task.taskStatus)));
  await DeliveryRequestModel.updateMany(
    { orderId: request.id, taskStatus: { $in: ["pending", "accepted", "picked_up"] } },
    {
      taskStatus: "cancelled",
      $push: { timelineEvents: { status: "CANCELLED", description: reason ? `Task cancelled with order: ${reason}` : "Task cancelled with tailoring request", timestamp: new Date(), ...(actor ?? { userName: "System" }) } }
    }
  );

  emitToCustomer(request.customerId, "customer:order_status_updated", { requestId: request.id, status: "CANCELLED" });
  const acceptedQuote = await findSelectedQuote(request.id, request.selectedQuoteId);
  if (acceptedQuote?.tailorId) {
    emitToTailor(acceptedQuote.tailorId, "tailoring:order_cancelled", { orderId: request.id, requestId: request.id, status: "cancelled" });
    emitToTailor(acceptedQuote.tailorId, "tailoring:delivery_status_updated", { orderId: request.id, status: "cancelled" });
    const tailor = await TailorModel.findById(acceptedQuote.tailorId).select("userId");
    if (tailor?.userId) {
      await sendPushToUsers([tailor.userId], {
        title: "Order cancelled",
        body: `${requestItemCount(request) === 1 ? request.clothType : `${requestItemCount(request)} clothing items`} order ${request.id.slice(0, 8).toUpperCase()} has been cancelled by the customer.`,
        data: { type: "ORDER_CANCELLED", requestId: request.id, orderId: request.id, screen: "orderDetails" },
        channelId: "tailor-new-requests-v2",
        categoryId: "TAILOR_QUOTE_ACCEPTED",
        sound: "ding.mp3",
        actions: ["View Details"],
        targetApps: ["tailor"]
      });
    }
  }
  const measurementTailorId = cancelledVisit?.assignedTailorId;
  if (measurementTailorId && cancelledVisit) {
    const measurementTailor = await TailorModel.findOne({
      $or: [{ _id: measurementTailorId }, { userId: measurementTailorId }, { darjiTailorId: measurementTailorId }]
    }).select("_id userId");
    emitToTailor(measurementTailor?.id ?? measurementTailorId, "measurement:visit_cancelled", { visit: cancelledVisit.toJSON(), requestId: request.id });
    if (measurementTailor?.userId) {
      await sendPushToUsers([measurementTailor.userId], {
        title: "Measurement visit cancelled",
        body: `The ${cancelledVisit.preferredMeasurementSlot ? `${cancelledVisit.preferredMeasurementSlot} ` : ""}measurement visit for order ${request.id.slice(0, 8).toUpperCase()} has been cancelled.`,
        data: {
          // Do not include MEASUREMENT_VISIT in non-actionable update types.
          // Older tailor APKs use that phrase to trigger the full-screen
          // Accept/Deny overlay even when darjiIncomingRequest is false.
          type: "MEASUREMENT_CANCELLED",
          visitId: cancelledVisit.id,
          requestId: request.id,
          preferredMeasurementSlot: cancelledVisit.preferredMeasurementSlot ?? "",
          slot: cancelledVisit.preferredMeasurementSlot ?? "",
          screen: "measurementVisits"
        },
        channelId: "tailor-pickup-updates-v2",
        categoryId: "DARJI_ORDER",
        sound: "ding.mp3",
        targetApps: ["tailor"]
      });
    }
  }
  await sendPushToUsers([request.customerId], {
    title: "Order cancelled",
    body: `Your order ${request.id.slice(0, 8).toUpperCase()} and any pending measurement visit have been cancelled.`,
    data: { type: "ORDER_CANCELLED", requestId: request.id, orderId: request.id, screen: "trackOrder" },
    channelId: "customer-orders-v2",
    categoryId: "DARJI_ORDER",
    sound: "ding.mp3",
    targetApps: ["customer"]
  });
  emitToDeliveryPartners("delivery:task_cancelled", { orderId: request.id, taskIds: tasks.map((task) => task.id) });
  const assignedPartnerIds = [...new Set(tasks.map((task) => task.assignedDeliveryPartnerId).filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (assignedPartnerIds.length) {
    const assignedPartners = await DeliveryPartnerModel.find({ _id: { $in: assignedPartnerIds } }).select("userId");
    const userIds = assignedPartners.map((partner) => partner.userId).filter(Boolean);
    if (userIds.length) {
      await sendPushToUsers(userIds, {
        title: "Delivery cancelled",
        body: `${requestItemCount(request) === 1 ? request.clothType : `${requestItemCount(request)} clothing items`} pickup for order ${request.id.slice(0, 8).toUpperCase()} has been cancelled.`,
        data: { type: "DELIVERY_CANCELLED", requestId: request.id, orderId: request.id, screen: "pickupDetails" },
        channelId: "delivery-updates-v2",
        categoryId: "DELIVERY_PICKUP_REQUEST",
        sound: "ding.mp3",
        actions: ["View Details"],
        targetApps: ["delivery"]
      });
    }
  }
  return updated;
}

export async function listDeliveryRequestsController(req: Request, res: Response) {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const partner = req.user!.role === "DELIVERY_PARTNER" ? await DeliveryPartnerModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "DELIVERY_PARTNER") {
    if (!partner) throw new AppError(404, "Delivery partner profile not found");
    if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to access delivery jobs");
  }
  const where: Record<string, unknown> = {};

  if (req.user!.role === "DELIVERY_PARTNER" && partner) {
    where.retryStatus = { $ne: "ACTION_REQUIRED" };
    where.$or = [
      {
        taskStatus: "pending",
        $or: [{ serviceLevel: "INSTANT" }, { notificationSentAt: { $exists: true } }]
      },
      { assignedDeliveryPartnerId: partner._id }
    ];
  } else if (status === "pending" || status === "OPEN") {
    where.taskStatus = "pending";
  } else if (status) {
    where.taskStatus = status.toLowerCase();
  }

  const requests = await DeliveryRequestModel.find(where).sort({ retryCount: -1, nextScheduledBatch: 1, createdAt: -1 }).limit(100);
  const batchIds = [...new Set(requests.map((request) => String(request.batchId ?? "")).filter(Boolean))];
  const batches = batchIds.length ? await DeliveryBatchModel.find({ batchId: { $in: batchIds } }) : [];
  const batchById = new Map(batches.map((batch) => [String(batch.batchId), batch]));
  const redactUnassignedPartnerContacts = (payload: Record<string, unknown>) => {
    if (req.user!.role !== "DELIVERY_PARTNER" || !partner) return payload;
    if (String(payload.assignedDeliveryPartnerId ?? "") === String(partner._id)) return payload;
    const { customerPhone: _customerPhone, tailorPhone: _tailorPhone, ...redacted } = payload;
    return redacted;
  };
  res.json({
    data: requests.map((request) => {
      const payload = deliveryPayloadWithTimeline(request);
      const batch = request.batchId ? batchById.get(String(request.batchId)) : undefined;
      if (!batch) return redactUnassignedPartnerContacts(payload);
      return redactUnassignedPartnerContacts({
        ...payload,
        batchOrdersCount: Number(batch.ordersCount ?? 0) || undefined,
        batchEstimatedEarnings: Number(batch.estimatedPayout ?? batch.estimatedEarnings ?? 0) || undefined,
        batchFinalPayout: Number(batch.finalPayout ?? 0) || undefined,
        batchPayableDistanceMeters: Number(batch.payableOptimizedDistanceMeters ?? 0) || undefined,
        batchEstimatedDurationSeconds: Number(batch.estimatedDurationSeconds ?? 0) || undefined,
        batchArea: batch.area,
        batchOptimizedStops: batch.optimizedStops ?? []
      });
    })
  });
}

export async function getDeliveryRequestController(req: Request, res: Response) {
  let partner: { _id: unknown; verificationStatus?: string } | null = null;
  if (req.user!.role === "DELIVERY_PARTNER") {
    partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id }).select("verificationStatus");
    if (!partner) throw new AppError(404, "Delivery partner profile not found");
    if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to access delivery jobs");
  }
  const request = await DeliveryRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Delivery request not found");
  const payload = deliveryPayloadWithTimeline(request);
  if (req.user!.role === "DELIVERY_PARTNER" && partner) {
    const assignedPartnerId = String(payload.assignedDeliveryPartnerId ?? "");
    const isAssignedToMe = assignedPartnerId === String(partner._id);
    const isOpenUnassigned = !assignedPartnerId && payload.taskStatus === "pending";
    if (!isAssignedToMe && !isOpenUnassigned) throw new AppError(403, "You can only view assigned or available delivery jobs");
    if (!isAssignedToMe) {
      const { customerPhone: _customerPhone, tailorPhone: _tailorPhone, ...redacted } = payload;
      res.json({ data: redacted });
      return;
    }
  }
  res.json({ data: payload });
}

async function assertCustomerCanManageDeliveryTask(req: Request) {
  const task = await DeliveryRequestModel.findById(String(req.params.id));
  if (!task) throw new AppError(404, "Delivery request not found");
  if (req.user!.role === "CUSTOMER" && task.customerId !== req.user!.id) throw new AppError(403, "You can only reschedule your own delivery");
  if (task.serviceLevel === "INSTANT") throw new AppError(409, "Instant deliveries cannot be rescheduled");
  if (task.taskStatus !== "pending") throw new AppError(409, "This delivery can no longer be rescheduled");
  if (!task.batchId) throw new AppError(409, "This delivery has not been placed in a scheduled batch yet");
  const batch = await DeliveryBatchModel.findOne({ batchId: task.batchId });
  if (!batch) throw new AppError(404, "Delivery batch not found");
  const now = new Date();
  if (["locked", "active", "completed", "cancelled"].includes(String(batch.status)) || new Date(batch.lockAt) <= now) {
    throw new AppError(409, "This delivery batch is already locked");
  }
  return { task, batch };
}

function deliverySlotLabel(slot: { deliveryRound: string; roundAt: Date; lockAt: Date }) {
  return {
    deliveryRound: slot.deliveryRound,
    roundAt: slot.roundAt,
    lockAt: slot.lockAt,
    label: `${slot.roundAt.toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "Asia/Kolkata" })} - ${slot.deliveryRound === DeliveryRound.ONE_PM ? "1 PM" : "6 PM"}`
  };
}

const rescheduleDeliverySchema = z.object({
  deliveryRound: z.enum([DeliveryRound.ONE_PM, DeliveryRound.SIX_PM]),
  roundAt: z.coerce.date()
});

export async function listDeliveryRescheduleOptionsController(req: Request, res: Response) {
  const { batch } = await assertCustomerCanManageDeliveryTask(req);
  const slots = await nextTwoBatchSlotsAfter(new Date(batch.roundAt));
  res.json({ data: slots.map(deliverySlotLabel) });
}

export async function rescheduleDeliveryTaskController(req: Request, res: Response) {
  const { batch: currentBatch } = await assertCustomerCanManageDeliveryTask(req);
  const input = rescheduleDeliverySchema.parse(req.body);
  const openSlots = await nextTwoBatchSlotsAfter(new Date(currentBatch.roundAt));
  const selected = openSlots.find((slot) => slot.deliveryRound === input.deliveryRound && slot.roundAt.getTime() === input.roundAt.getTime());
  if (!selected) throw new AppError(400, "Choose one of the available delivery slots");
  const batch = await moveTaskToScheduledBatch(String(req.params.id), selected);
  if (!batch) throw new AppError(500, "Could not reschedule delivery batch");
  const task = await DeliveryRequestModel.findByIdAndUpdate(
    String(req.params.id),
    { $push: { timelineEvents: { status: "RESCHEDULED", description: `Delivery rescheduled to ${deliverySlotLabel(selected).label}`, timestamp: new Date(), ...actorTimelineFields(req) } } },
    { returnDocument: "after" }
  );
  if (!task) throw new AppError(404, "Delivery request not found");

  emitToCustomer(task.customerId, "customer:delivery_status_updated", {
    taskId: task.id,
    orderId: task.orderId,
    tailoringRequestId: task.orderId,
    status: "delivery_rescheduled",
    deliveryTask: task.toJSON()
  });
  await sendPushToUsers([task.customerId], {
    title: "Delivery rescheduled",
    body: `Your delivery is now planned for ${deliverySlotLabel(selected).label}.`,
    data: { type: "DELIVERY_RESCHEDULED", taskId: task.id, orderId: String(task.orderId), batchId: String(batch.batchId), screen: "trackOrder" },
    channelId: "customer-orders-v2",
    categoryId: "DARJI_ORDER",
    sound: "ding.mp3"
  });
  res.json({ data: { task, batch, slot: deliverySlotLabel(selected) } });
}

export async function watchDeliveryRequestsController(req: Request, res: Response) {
  const parsedAfter = Number(req.query.after);
  const afterId = Number.isFinite(parsedAfter) ? parsedAfter : latestDeliveryEventId();
  const partner = req.user!.role === "DELIVERY_PARTNER" ? await DeliveryPartnerModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "DELIVERY_PARTNER") {
    if (!partner) throw new AppError(404, "Delivery partner profile not found");
    if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to access delivery jobs");
  }
  const events = await waitForDeliveryEvents(afterId, partner?.id, 5 * 60 * 1000);
  const cursor = events.at(-1)?.id ?? latestDeliveryEventId();

  res.setHeader("Cache-Control", "no-store");
  res.json({ data: { cursor, events } });
}

export async function acceptDeliveryRequestController(req: Request, res: Response) {
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner) throw new AppError(404, "Delivery partner profile not found");
  if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to accept delivery jobs");
  if (!partner.isAvailable) throw new AppError(400, "Go online before accepting delivery jobs");
  assertFreshDeliveryLocation(partner);

  const claim = await assignBatchToPartnerFromTask(String(req.params.id), partner);
  const request = claim?.request;
  if (!request) throw new AppError(409, "Delivery request is no longer available");
  const acceptedTasks = claim.acceptedTasks?.length ? claim.acceptedTasks : [request];
  await DeliveryRequestModel.updateMany(
    { _id: { $in: acceptedTasks.map((task) => task.id) } },
    { $push: { timelineEvents: { status: "ACCEPTED", description: "Delivery partner accepted the task", timestamp: new Date(), ...actorTimelineFields(req) } } }
  );

  emitDeliveryEvent({ type: "DELIVERY_REQUEST_ACCEPTED", requestId: request.id, deliveryPartnerId: partner.id });
  emitToDeliveryPartners("delivery:task_accepted", { taskId: request.id, deliveryPartnerId: partner.id });
  emitToDeliveryPartner(partner.id, "delivery:task_assigned", {
    ...request.toJSON(),
    batchTasks: acceptedTasks.map((task) => task.toJSON())
  });
  await TailoringRequestModel.findByIdAndUpdate(request.orderId, { orderStatus: request.type === "customer_to_tailor" ? "pickup_started" : "out_for_delivery" });
  emitToCustomer(request.customerId, "customer:delivery_status_updated", {
    requestId: request.id,
    tailoringRequestId: request.orderId,
    status: request.type === "customer_to_tailor" ? "PICKUP_STARTED" : "OUT_FOR_DELIVERY",
    deliveryRequest: request.toJSON()
  });
  await sendPushToUsers([request.customerId], {
    title: request.type === "customer_to_tailor" ? "Pickup started" : "Out for delivery",
    body: request.type === "customer_to_tailor" ? "A delivery partner is heading to pick up your clothes." : "Your stitched clothes are on the way.",
    data: {
      type: "DELIVERY_REQUEST_ACCEPTED",
      requestId: request.id,
      tailoringRequestId: request.orderId,
      screen: "trackOrder"
    },
    channelId: "customer-orders-v2",
    categoryId: "DARJI_ORDER",
    sound: "ding.mp3",
    actions: ["View Order"]
  });
  await sendNewOrderScheduledNotification(partner, request);
  const assignedTailor = await TailorModel.findById(request.tailorId).select("userId");
  if (request.type === "customer_to_tailor" && assignedTailor?.userId) {
    await sendPushToUsers([assignedTailor.userId], {
      title: "Pickup partner assigned",
      body: "A delivery partner has accepted the customer pickup task.",
      data: { type: "PICKUP_PARTNER_ASSIGNED", taskId: request.id, orderId: request.orderId, screen: "orderDetails" },
      channelId: "tailor-pickup-updates-v2",
      categoryId: "DARJI_ORDER",
      sound: "ding.mp3",
      actions: ["View Order"]
    });
  }
  res.json({ data: { ...request.toJSON(), batchTasks: acceptedTasks.map((task) => task.toJSON()) } });
}

const declineAssignmentSchema = z.object({
  reason: z.string().trim().max(80).optional()
});

export async function rejectDeliveryRequestController(req: Request, res: Response) {
  const input = declineAssignmentSchema.parse(req.body);
  const partner = req.user!.role === "DELIVERY_PARTNER" ? await DeliveryPartnerModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "DELIVERY_PARTNER") {
    if (!partner) throw new AppError(404, "Delivery partner profile not found");
    if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to reject delivery jobs");
  }

  const request = await DeliveryRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Delivery request not found");
  if (request.taskStatus !== "pending") {
    return res.json({ data: { declined: true, requestId: request.id, status: request.taskStatus } });
  }

  emitDeliveryEvent({
    type: "DELIVERY_REQUEST_DECLINED",
    requestId: request.id,
    deliveryPartnerId: partner?.id,
    reason: input.reason ?? "partner_rejected"
  });
  emitToAdmins("delivery:task_declined", {
    taskId: request.id,
    deliveryPartnerId: partner?.id,
    reason: input.reason ?? "partner_rejected"
  });
  res.json({ data: { declined: true, requestId: request.id } });
}

export async function declineTailoringRequestController(req: Request, res: Response) {
  const input = declineAssignmentSchema.parse(req.body);
  const tailor = req.user!.role === "TAILOR" ? await TailorModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "TAILOR") {
    if (!tailor) throw new AppError(404, "Tailor profile not found");
    if (tailor.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to reject requests");
  }

  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status !== "QUOTE_REQUESTED") {
    return res.json({ data: { declined: true, requestId: request.id, status: request.status } });
  }

  emitTailoringEvent({
    type: "TAILORING_REQUEST_DECLINED",
    requestId: request.id,
    tailorId: tailor?.id,
    reason: input.reason ?? "partner_rejected"
  });
  emitToAdmins("tailoring:request_declined", {
    requestId: request.id,
    tailorId: tailor?.id,
    reason: input.reason ?? "partner_rejected"
  });
  res.json({ data: { declined: true, requestId: request.id } });
}

export async function failDeliveryTaskController(req: Request, res: Response) {
  const input = failDeliveryTaskSchema.parse(req.body);
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner && req.user!.role !== "ADMIN") throw new AppError(404, "Delivery partner profile not found");
  if (partner?.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to update delivery jobs");
  if (partner) assertDeliveryPartnerOnline(partner);
  if (partner) assertFreshDeliveryLocation(partner);

  const ownerFilter = req.user!.role === "ADMIN" ? {} : { assignedDeliveryPartnerId: partner!.id };
  const task = await DeliveryRequestModel.findOne({
    _id: String(req.params.id),
    ...ownerFilter,
    taskStatus: { $in: ["accepted", "picked_up"] }
  });
  if (!task) throw new AppError(409, "Only active delivery tasks can be marked failed");

  const failedAt = new Date();
  const retryPlan = retryBatchForReason(input.reason, failedAt);
  const retryCount = Number(task.retryCount ?? 0) + 1;
  const reachedMaxRetries = retryCount >= 3 && retryPlan.action === "retry_scheduled";
  const action = reachedMaxRetries ? "admin_review" : retryPlan.action;
  const isCancelled = action === "cancelled";
  const needsAdmin = action === "admin_review";
  const roundAt = action === "retry_scheduled" ? retryPlan.roundAt : undefined;
  const deliveryRound = action === "retry_scheduled" ? retryPlan.deliveryRound : undefined;

  if (task.batchId) {
    await DeliveryBatchModel.updateOne({ batchId: task.batchId }, { $pull: { tasks: task.id } });
  }

  const updated = await DeliveryRequestModel.findByIdAndUpdate(
    task.id,
    {
      $set: {
        taskStatus: isCancelled ? "cancelled" : "pending",
        retryStatus: isCancelled ? "CANCELLED" : needsAdmin ? "ACTION_REQUIRED" : "PENDING_RETRY",
        retryCount,
        lastFailureReason: input.reason,
        lastFailureAt: failedAt,
        nextScheduledBatch: roundAt,
        nextDeliveryRound: deliveryRound,
        ...(deliveryRound ? { deliveryRound, shift: deliveryRound === DeliveryRound.ONE_PM ? "morning" : "evening" } : {}),
        ...(roundAt ? { roundAt, ...etaWindowForRound(roundAt), ...routePositionFields() } : {})
      },
      $unset: {
        assignedDeliveryPartnerId: "",
        assignedDeliveryBoyId: "",
        batchId: "",
        deadlineAt: "",
        acceptedAt: "",
        pickupOtpVerifiedAt: "",
        dropOtpVerifiedAt: ""
      },
      $push: {
        failureHistory: {
          reason: input.reason,
          note: input.note,
          failedAt,
          action,
          nextScheduledBatch: roundAt,
          deliveryRound,
          actorId: req.user!.id
        },
        timelineEvents: {
          status: isCancelled ? "CANCELLED" : needsAdmin ? "ACTION_REQUIRED" : "RETRY_SCHEDULED",
          description: input.note ? `${input.reason}: ${input.note}` : input.reason,
          timestamp: failedAt,
          ...actorTimelineFields(req)
        }
      }
    },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError(404, "Delivery request not found");

  const orderStatus = isCancelled ? "cancelled" : needsAdmin ? "delivery_issue" : "delivery_retry_scheduled";
  await TailoringRequestModel.findByIdAndUpdate(updated.orderId, { orderStatus });
  if (partner) emitToDeliveryPartner(partner.id, "delivery:task_updated", updated.toJSON());
  emitToAdmins("delivery:retry_updated", { task: updated.toJSON(), action });
  emitToCustomer(updated.customerId, "customer:delivery_status_updated", {
    taskId: updated.id,
    orderId: updated.orderId,
    tailoringRequestId: updated.orderId,
    status: orderStatus,
    deliveryTask: updated.toJSON()
  });

  await sendPushToUsers([updated.customerId], {
    title: isCancelled ? "Delivery cancelled" : needsAdmin ? "Delivery needs attention" : "Delivery rescheduled",
    body: isCancelled
      ? "Your delivery was cancelled as requested."
      : needsAdmin
        ? "We could not complete the delivery. Darji support will review it."
        : `We will try again in the ${deliveryRound === DeliveryRound.ONE_PM ? "1 PM" : "6 PM"} delivery batch.`,
    data: { type: "DELIVERY_RETRY_UPDATED", taskId: updated.id, orderId: updated.orderId, screen: "trackOrder" },
    channelId: "customer-orders-v2",
    categoryId: "DARJI_ORDER",
    sound: "ding.mp3"
  });

  res.json({ data: updated });
}

export async function listDeliveryRetriesController(_req: Request, res: Response) {
  const tasks = await DeliveryRequestModel.find({
    retryStatus: { $in: ["PENDING_RETRY", "ACTION_REQUIRED"] },
    taskStatus: { $ne: "delivered" }
  }).sort({ retryStatus: 1, retryCount: -1, nextScheduledBatch: 1, lastFailureAt: -1 }).limit(100);
  res.json({ data: tasks });
}

export async function retryDeliveryTaskNowController(req: Request, res: Response) {
  const input = adminRetryNowSchema.parse(req.body);
  const now = new Date();
  const fallback = input.deliveryRound ? nextSpecificDeliveryRound(input.deliveryRound, now) : getDeliveryRoundForTime(now, defaultDeliveryRounds);
  const roundAt = input.roundAt ?? fallback.roundAt;
  const deliveryRound = input.deliveryRound ?? fallback.deliveryRound;
  const task = await DeliveryRequestModel.findByIdAndUpdate(
    String(req.params.id),
    {
      $set: {
        taskStatus: "pending",
        retryStatus: "PENDING_RETRY",
        nextScheduledBatch: roundAt,
        nextDeliveryRound: deliveryRound,
        deliveryRound,
        roundAt,
        shift: deliveryRound === DeliveryRound.ONE_PM ? "morning" : "evening",
        ...etaWindowForRound(roundAt),
        ...routePositionFields()
      },
      $unset: {
        assignedDeliveryPartnerId: "",
        assignedDeliveryBoyId: "",
        batchId: "",
        deadlineAt: "",
        acceptedAt: "",
        pickupOtpVerifiedAt: "",
        dropOtpVerifiedAt: ""
      },
      $push: {
        failureHistory: {
          reason: "Admin retry",
          failedAt: now,
          action: "retry_now",
          nextScheduledBatch: roundAt,
          deliveryRound,
          actorId: req.user!.id
        },
        timelineEvents: { status: "RETRY_SCHEDULED", description: `Administrator scheduled a retry for ${deliveryRound}`, timestamp: now, ...actorTimelineFields(req) }
      }
    },
    { returnDocument: "after" }
  );
  if (!task) throw new AppError(404, "Delivery request not found");
  await TailoringRequestModel.findByIdAndUpdate(task.orderId, { orderStatus: "delivery_retry_scheduled" });
  emitToAdmins("delivery:retry_updated", { task: task.toJSON(), action: "retry_now" });
  emitToDeliveryPartners("delivery:retry_available", task.toJSON());
  res.json({ data: task });
}

export async function resolveDeliveryRetryController(req: Request, res: Response) {
  const task = await DeliveryRequestModel.findByIdAndUpdate(
    String(req.params.id),
    {
      $set: { retryStatus: "RESOLVED", taskStatus: "pending" },
      $push: {
        failureHistory: {
          reason: "Admin resolved",
          failedAt: new Date(),
          action: "resolved",
          actorId: req.user!.id
        },
        timelineEvents: { status: "RETRY_RESOLVED", description: "Administrator resolved the delivery exception", timestamp: new Date(), ...actorTimelineFields(req) }
      }
    },
    { returnDocument: "after" }
  );
  if (!task) throw new AppError(404, "Delivery request not found");
  emitToAdmins("delivery:retry_updated", { task: task.toJSON(), action: "resolved" });
  res.json({ data: task });
}

export async function cancelDeliveryRetryController(req: Request, res: Response) {
  const task = await DeliveryRequestModel.findByIdAndUpdate(
    String(req.params.id),
    {
      $set: { retryStatus: "CANCELLED", taskStatus: "cancelled", lastFailureReason: "Customer cancelled", lastFailureAt: new Date() },
      $push: {
        failureHistory: {
          reason: "Admin cancelled",
          failedAt: new Date(),
          action: "cancelled",
          actorId: req.user!.id
        },
        timelineEvents: { status: "CANCELLED", description: "Administrator cancelled the delivery retry", timestamp: new Date(), ...actorTimelineFields(req) }
      }
    },
    { returnDocument: "after" }
  );
  if (!task) throw new AppError(404, "Delivery request not found");
  await TailoringRequestModel.findByIdAndUpdate(task.orderId, { orderStatus: "cancelled" });
  emitToAdmins("delivery:retry_updated", { task: task.toJSON(), action: "cancelled" });
  emitToCustomer(task.customerId, "customer:delivery_status_updated", { taskId: task.id, orderId: task.orderId, tailoringRequestId: task.orderId, status: "cancelled", deliveryTask: task.toJSON() });
  res.json({ data: task });
}

export async function updateDeliveryTaskStatusController(req: Request, res: Response) {
  const input = updateDeliveryTaskSchema.parse(req.body);
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner) throw new AppError(404, "Delivery partner profile not found");
  if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to update delivery jobs");
  assertDeliveryPartnerOnline(partner);
  assertFreshDeliveryLocation(partner);

  const expectedStatus = input.status === "picked_up" ? "accepted" : "picked_up";
  const existingTask = await DeliveryRequestModel.findOne({
    _id: String(req.params.id),
    assignedDeliveryPartnerId: partner.id,
    taskStatus: expectedStatus
  });
  if (!existingTask) throw new AppError(409, `Task must be ${expectedStatus} before it can be ${input.status}`);
  if (input.status === "picked_up") {
    if (!existingTask.pickupOtpVerifiedAt) throw new AppError(409, "Verify the pickup OTP first");
    if (existingTask.type === "customer_to_tailor") {
      const requiredPhotos = 1;
      const clothPhotoCount = existingTask.clothPhotos?.length ?? 0;
      if (clothPhotoCount < requiredPhotos) {
        throw new AppError(409, `Upload pickup photo for item ${clothPhotoCount + 1} of ${requiredPhotos} first`);
      }
    }
  } else {
    if (!existingTask.dropOtpVerifiedAt) throw new AppError(409, "Verify the delivery OTP first");
    if (existingTask.type === "tailor_to_customer") {
      const requiredPhotos = Math.max(1, Number(existingTask.itemCount ?? 1));
      const deliveryPhotoCount = existingTask.deliveryPhotos?.length ?? 0;
      if (deliveryPhotoCount < requiredPhotos) {
        throw new AppError(409, `Upload final delivery photo for item ${deliveryPhotoCount + 1} of ${requiredPhotos} first`);
      }
    }
    if (existingTask.type === "tailor_to_customer" && existingTask.paymentMethod === "COD" && existingTask.cashCollectionRequired && !existingTask.cashCollected) {
      throw new AppError(409, "Confirm COD cash collection before completing delivery");
    }
  }

  const task = await DeliveryRequestModel.findOneAndUpdate(
    { _id: String(req.params.id), assignedDeliveryPartnerId: partner.id, taskStatus: expectedStatus },
    {
      taskStatus: input.status,
      ...(input.status === "picked_up" ? { pickedUpAt: new Date() } : { deliveredAt: new Date() }),
      $push: {
        timelineEvents: {
          status: input.status.toUpperCase(),
          description: input.status === "picked_up"
            ? (existingTask.type === "customer_to_tailor" ? "Clothes picked up from customer" : "Finished clothes picked up from tailor")
            : (existingTask.type === "customer_to_tailor" ? "Clothes delivered to tailor" : "Finished clothes delivered to customer"),
          timestamp: new Date(),
          ...actorTimelineFields(req)
        }
      }
    },
    { returnDocument: "after" }
  );
  if (!task) throw new AppError(409, `Task must be ${expectedStatus} before it can be ${input.status}`);

  const orderStatus = input.status === "picked_up"
    ? (task.type === "customer_to_tailor" ? "picked_up_from_customer" : "out_for_delivery")
    : (task.type === "customer_to_tailor" ? "received_by_tailor" : "completed");
  await TailoringRequestModel.findByIdAndUpdate(task.orderId, { orderStatus });
  if (input.status === "delivered") {
    if (task.serviceLevel === "INSTANT" || !task.batchId) {
      const payout = Number(task.finalPayout ?? task.estimatedPayout ?? task.estimatedEarnings ?? 0);
      await DeliveryRequestModel.findByIdAndUpdate(task.id, { finalPayout: payout, estimatedPayout: task.estimatedPayout ?? payout });
      await creditOrderEarning({
        userId: partner.userId,
        userType: "DELIVERY_PARTNER",
        orderId: task.id,
        amount: payout,
        remarks: `Delivery earning for ${task.taskId ?? task.id}`,
        createdBy: "system"
      });
    } else {
      const batchTasks = await DeliveryRequestModel.find({ batchId: task.batchId, taskStatus: { $ne: "cancelled" } }).select("taskStatus");
      const batchComplete = batchTasks.length > 0 && batchTasks.every((item) => String(item.taskStatus) === "delivered");
      if (batchComplete) {
        const batch = await DeliveryBatchModel.findOneAndUpdate(
          { batchId: task.batchId, finalPayout: { $exists: false } },
          [{ $set: { finalPayout: { $ifNull: ["$estimatedPayout", "$estimatedEarnings"] }, status: "completed" } }],
          { returnDocument: "after" }
        );
        if (batch) {
          await creditOrderEarning({
            userId: partner.userId,
            userType: "DELIVERY_PARTNER",
            orderId: batch.batchId,
            amount: Number(batch.finalPayout ?? batch.estimatedPayout ?? batch.estimatedEarnings ?? 0),
            remarks: `Batch delivery earning for ${batch.deliveryRound}`,
            createdBy: "system"
          });
        }
      }
    }

    if (task.type === "tailor_to_customer") {
      const acceptedQuote = await findSelectedQuote(task.orderId);
      const tailorProfile = acceptedQuote ? await TailorModel.findById(acceptedQuote.tailorId).select("userId") : null;
      if (tailorProfile?.userId && acceptedQuote) {
        await creditOrderEarning({
          userId: tailorProfile.userId,
          userType: "TAILOR",
          orderId: task.orderId,
          amount: Number(acceptedQuote.price ?? 0),
          remarks: `Tailor earning for order ${task.orderId.slice(0, 8).toUpperCase()}`,
          createdBy: "system"
        });
      }
    }
  }
  emitToDeliveryPartner(partner.id, "delivery:task_updated", task.toJSON());
  emitToCustomer(task.customerId, "customer:delivery_status_updated", { taskId: task.id, orderId: task.orderId, tailoringRequestId: task.orderId, status: orderStatus, deliveryTask: task.toJSON() });
  if (task.tailorId) {
    emitToTailor(task.tailorId, "tailoring:delivery_status_updated", { taskId: task.id, orderId: task.orderId, status: orderStatus, deliveryTask: task.toJSON() });
  }

  if (input.status === "picked_up") {
    await sendPushToUsers([task.customerId], {
      title: task.type === "customer_to_tailor" ? "Pickup completed" : "Out for delivery",
      body: task.type === "customer_to_tailor" ? "Your clothes have been collected." : "Your stitched clothes are on the way.",
      data: {
        type: task.type === "customer_to_tailor" ? "PICKUP_COMPLETED" : "OUT_FOR_DELIVERY",
        taskId: task.id,
        orderId: task.orderId,
        screen: "trackOrder"
      },
      channelId: "customer-orders-v2",
      categoryId: "DARJI_ORDER",
      sound: "ding.mp3"
    });
    if (task.type === "customer_to_tailor") {
      const tailor = await TailorModel.findById(task.tailorId).select("userId");
      if (tailor?.userId) {
        await sendPushToUsers([tailor.userId], {
          title: "Pickup partner arriving",
          body: "The customer clothes have been collected and are heading to your shop.",
          data: { type: "PICKUP_IN_TRANSIT", taskId: task.id, orderId: task.orderId, screen: "orderDetails" },
          channelId: "tailor-pickup-updates-v2",
          categoryId: "DARJI_ORDER",
          sound: "ding.mp3",
          actions: ["View Order"]
        });
      }
    }
  } else {
    const tailor = await TailorModel.findById(task.tailorId).select("userId");
    if (task.type === "customer_to_tailor") {
      if (tailor?.userId) {
        await sendPushToUsers([tailor.userId], {
          title: "Pickup completed",
          body: "The customer package has reached your shop.",
          channelId: "tailor-pickup-updates-v2",
          categoryId: "DARJI_ORDER",
          sound: "ding.mp3",
          data: { type: "PICKUP_COMPLETED", taskId: task.id, orderId: task.orderId, screen: "orderDetails" }
        });
      }
    } else {
      await sendOrderCompletedNotification({
        userId: task.customerId,
        title: "Order delivered",
        body: "Your stitched order has been delivered.",
        data: { type: "ORDER_COMPLETED", taskId: task.id, orderId: task.orderId, screen: "orderDetails" }
      });
    }
  }
  res.json({ data: task });
}

export async function verifyDeliveryTaskOtpController(req: Request, res: Response) {
  const input = deliveryTaskOtpSchema.parse(req.body);
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner) throw new AppError(404, "Delivery partner profile not found");
  if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to update delivery jobs");
  assertDeliveryPartnerOnline(partner);
  assertFreshDeliveryLocation(partner);
  const expectedStatus = input.stage === "pickup" ? "accepted" : "picked_up";
  const task = await DeliveryRequestModel.findOne({
    _id: String(req.params.id),
    assignedDeliveryPartnerId: partner.id,
    taskStatus: expectedStatus
  });
  if (!task) throw new AppError(409, `${input.stage === "pickup" ? "Pickup" : "Delivery"} OTP is not available at this stage`);
  const expectedOtp = deliveryTaskOtp(task, input.stage);
  if (!otpMatches(input.otp, expectedOtp)) throw new AppError(400, "Incorrect OTP. Ask the recipient to check and try again.");

  const timestampField = input.stage === "pickup" ? "pickupOtpVerifiedAt" : "dropOtpVerifiedAt";
  const updated = await DeliveryRequestModel.findByIdAndUpdate(task.id, {
    [timestampField]: new Date(),
    $push: { timelineEvents: { status: input.stage === "pickup" ? "PICKUP_OTP_VERIFIED" : "DROP_OTP_VERIFIED", description: `${input.stage === "pickup" ? "Pickup" : "Final handoff"} OTP verified`, timestamp: new Date(), ...actorTimelineFields(req) } }
  }, { returnDocument: "after" });
  if (updated) emitToDeliveryPartner(partner.id, "delivery:task_updated", updated.toJSON());
  if (updated) {
    const realtimeStatus =
      updated.type === "customer_to_tailor" && input.stage === "drop"
        ? "received_by_tailor"
        : updated.type === "tailor_to_customer" && input.stage === "pickup"
          ? "ready_for_delivery"
          : undefined;
    if (realtimeStatus) {
      await TailoringRequestModel.findByIdAndUpdate(updated.orderId, { orderStatus: realtimeStatus });
      emitToCustomer(updated.customerId, "customer:delivery_status_updated", {
        taskId: updated.id,
        orderId: updated.orderId,
        tailoringRequestId: updated.orderId,
        status: realtimeStatus,
        deliveryTask: updated.toJSON()
      });
      if (updated.tailorId) {
        emitToTailor(updated.tailorId, "tailoring:delivery_status_updated", {
          taskId: updated.id,
          orderId: updated.orderId,
          status: realtimeStatus,
          deliveryTask: updated.toJSON()
        });
      }
    }
    await sendOtpNotification({
      userId: updated.customerId,
      title: input.stage === "pickup" ? "Pickup OTP verified" : "Delivery OTP verified",
      body: input.stage === "pickup" ? "Your clothes handoff was verified successfully." : "Your delivery handoff was verified successfully.",
      data: { type: "OTP_VERIFICATION", taskId: updated.id, orderId: updated.orderId, screen: "trackOrder" }
    });
  }
  res.json({ data: updated });
}

export async function saveDeliveryTaskPhotosController(req: Request, res: Response) {
  const input = deliveryTaskPhotosSchema.parse(req.body);
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner) throw new AppError(404, "Delivery partner profile not found");
  if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to update delivery jobs");
  assertDeliveryPartnerOnline(partner);
  assertFreshDeliveryLocation(partner);
  const task = await DeliveryRequestModel.findOne({
    _id: String(req.params.id),
    assignedDeliveryPartnerId: partner.id
  });
  if (!task) throw new AppError(404, "Delivery request not found");
  if (input.kind === "delivery") {
    if (task.taskStatus !== "picked_up") throw new AppError(409, "Final delivery photos can only be added before marking delivered");
    if (task.type !== "tailor_to_customer") throw new AppError(400, "Final delivery photos are only required for customer delivery");
    if (!task.dropOtpVerifiedAt) throw new AppError(409, "Verify the delivery OTP before uploading photos");
  } else {
    if (task.taskStatus !== "accepted") throw new AppError(409, "Pickup photos can only be added before pickup");
    if (task.type !== "customer_to_tailor") throw new AppError(400, "Pickup photos are not required for tailor collection");
    if (!task.pickupOtpVerifiedAt) throw new AppError(409, "Verify the pickup OTP before uploading photos");
  }
  if (input.kind === "sample") {
    if (!task.sampleProvided) throw new AppError(400, "Sample photos are not required for this order");
    if (!(task.clothPhotos?.length ?? 0)) throw new AppError(409, "Upload cloth photos before sample photos");
  }

  const field = input.kind === "cloth" ? "clothPhotos" : input.kind === "sample" ? "samplePhotos" : "deliveryPhotos";
  const updated = await DeliveryRequestModel.findByIdAndUpdate(task.id, {
    [field]: input.photos,
    $push: { timelineEvents: { status: `${input.kind.toUpperCase()}_PROOFS_UPDATED`, description: `${input.photos.length} ${input.kind} proof photo(s) saved`, timestamp: new Date(), ...actorTimelineFields(req) } }
  }, { returnDocument: "after" });
  if (updated) emitToDeliveryPartner(partner.id, "delivery:task_updated", updated.toJSON());
  res.json({ data: updated });
}

export async function confirmDeliveryCashCollectionController(req: Request, res: Response) {
  const input = cashCollectionSchema.parse(req.body);
  const partner = await DeliveryPartnerModel.findOne({ userId: req.user!.id });
  if (!partner) throw new AppError(404, "Delivery partner profile not found");
  if (partner.verificationStatus !== "VERIFIED") throw new AppError(403, "Complete admin verification to update delivery jobs");
  assertDeliveryPartnerOnline(partner);
  assertFreshDeliveryLocation(partner);

  const task = await DeliveryRequestModel.findOne({
    _id: String(req.params.id),
    assignedDeliveryPartnerId: partner.id,
    type: "tailor_to_customer",
    paymentMethod: "COD",
    taskStatus: "picked_up"
  });
  if (!task) throw new AppError(409, "COD collection is only available on final customer delivery");
  if (!task.dropOtpVerifiedAt) throw new AppError(409, "Verify the final delivery OTP before confirming cash collection");
  if (!input.collected) throw new AppError(400, "Cash collection confirmation was not provided");

  const updated = await DeliveryRequestModel.findByIdAndUpdate(
    task.id,
    {
      cashCollected: true,
      cashCollectedAt: new Date(),
      paymentStatus: "PAID",
      $push: { timelineEvents: { status: "COD_COLLECTED", description: "Cash on delivery collection confirmed", timestamp: new Date(), ...actorTimelineFields(req) } }
    },
    { returnDocument: "after" }
  );
  await TailoringRequestModel.findByIdAndUpdate(task.orderId, { paymentStatus: "PAID" });
  await PaymentModel.findOneAndUpdate({ orderId: task.orderId, method: "COD" }, { status: "PAID", paidAt: new Date() }, { sort: { createdAt: -1 } });
  
  // Log transaction
  await TransactionModel.create({
    userId: task.customerId,
    entityType: "CUSTOMER",
    type: "CREDIT",
    category: "COD",
    amount: task.totalAmount || 0, // Fallback if 0
    orderId: task.orderId,
    note: `Cash collected by delivery partner ${partner.userId}`
  });

  if (updated) emitToDeliveryPartner(partner.id, "delivery:task_updated", updated.toJSON());
  res.json({ data: updated });
}

export async function getDeliveryTaskOtpsController(req: Request, res: Response) {
  const orderId = String(req.params.orderId);
  const taskFilter: Record<string, unknown> = { orderId };
  const isAdmin = ["ADMIN", "SUPER_ADMIN"].includes(req.user!.role);
  if (!isAdmin) taskFilter.taskStatus = { $in: ["pending", "accepted", "picked_up"] };
  const tasks = await DeliveryRequestModel.find(taskFilter).sort({ createdAt: 1 });
  let tailorId: string | undefined;
  if (req.user!.role === "TAILOR") tailorId = (await TailorModel.findOne({ userId: req.user!.id }).select("_id"))?.id;
  const batchIds = [...new Set(tasks.map((task) => task.batchId).filter((batchId): batchId is string => typeof batchId === "string" && batchId.length > 0))];
  const batches = batchIds.length ? await DeliveryBatchModel.find({ batchId: { $in: batchIds } }).select("batchId status lockAt roundAt deliveryRound") : [];
  const batchById = new Map(batches.map((batch) => [batch.batchId, batch]));

  const visible = tasks.flatMap((task) => {
    const isCustomer = req.user!.role === "CUSTOMER" && task.customerId === req.user!.id;
    const isTailor = req.user!.role === "TAILOR" && task.tailorId === tailorId;
    if (!isCustomer && !isTailor && !["ADMIN", "SUPER_ADMIN"].includes(req.user!.role)) return [];
    const stages: Array<"pickup" | "drop"> = isAdmin
      ? (["pickup", "drop"] as const)
      : [isCustomer
        ? (task.type === "customer_to_tailor" ? "pickup" : "drop")
        : (task.type === "customer_to_tailor" ? "drop" : "pickup")];
    return stages.map((stage) => ({
      taskId: task.id,
      orderId: task.orderId,
      type: task.type,
      stage,
      otp: deliveryTaskOtp(task, stage),
      verified: stage === "pickup" ? Boolean(task.pickupOtpVerifiedAt) : Boolean(task.dropOtpVerifiedAt),
      taskStatus: task.taskStatus,
      retryStatus: task.retryStatus,
      retryCount: task.retryCount,
      lastFailureReason: task.lastFailureReason,
      deliveryRound: task.deliveryRound,
      roundAt: task.roundAt,
      nextScheduledBatch: task.nextScheduledBatch,
      etaWindowStart: task.etaWindowStart,
      etaWindowEnd: task.etaWindowEnd,
      routePosition: task.routePosition,
      routeTotal: task.routeTotal,
      batchId: task.batchId,
      batchStatus: task.batchId ? batchById.get(task.batchId)?.status : undefined,
      batchLockAt: task.batchId ? batchById.get(task.batchId)?.lockAt : undefined
    }));
  });
  res.json({ data: visible });
}

function assertCloudinaryConfigured() {
  if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
    throw new AppError(503, "Cloudinary is not configured on the backend");
  }
}

function fileKind(file: Express.Multer.File) {
  if (file.mimetype.startsWith("image/")) return "image" as const;
  if (file.mimetype.startsWith("video/")) return "video" as const;
  if (file.mimetype.startsWith("audio/")) return "audio" as const;
  throw new AppError(400, "Only image, video and audio uploads are allowed");
}

function validateFile(file: Express.Multer.File) {
  const kind = fileKind(file);
  const limit = kind === "image" ? IMAGE_MAX_BYTES : VIDEO_MAX_BYTES;

  if (file.size > limit) {
    const maxMb = kind === "image" ? 5 : 50;
    throw new AppError(400, `${kind === "image" ? "Photos" : kind === "audio" ? "Voice notes" : "Videos"} must be ${maxMb} MB or smaller`);
  }

  return kind;
}

async function uploadBuffer(file: Express.Multer.File, resourceType: "image" | "video" | "audio") {
  return new Promise<UploadApiResponse>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "darji/tailoring-requests",
        resource_type: resourceType === "audio" ? "video" : resourceType,
        use_filename: false,
        unique_filename: true
      },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error("Cloudinary upload failed"));
          return;
        }
        resolve(result);
      }
    );

    stream.end(file.buffer);
  });
}

export async function uploadTailoringMediaController(req: Request, res: Response) {
  assertCloudinaryConfigured();

  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw new AppError(400, "Attach at least one photo, video or voice note");
  if (files.length > MAX_FILES) throw new AppError(400, `Upload up to ${MAX_FILES} files at a time`);

  const uploaded = await Promise.all(
    files.map(async (file) => {
      const resourceType = validateFile(file);
      const result = await uploadBuffer(file, resourceType);
      return {
        url: result.secure_url,
        publicId: result.public_id,
        resourceType,
        bytes: result.bytes,
        format: result.format,
        originalName: file.originalname
      };
    })
  );

  res.status(201).json({ data: uploaded });
}

export async function uploadTailoringAuditMediaController(req: Request, res: Response) {
  assertCloudinaryConfigured();
  const input = auditMediaSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");

  const tailor = req.user!.role === "TAILOR" ? await TailorModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "TAILOR") {
    const acceptedQuote = await TailorQuoteModel.findOne({ requestId: request.id, tailorId: tailor?.id ?? "__none__", status: "ACCEPTED" });
    if (!acceptedQuote) throw new AppError(403, "Only the accepted tailor can upload order photos");
  }

  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) throw new AppError(400, "Attach at least one photo");
  const maxFiles = requestItemCount(request);
  const requestJson = request.toJSON() as { receivedMedia?: unknown[]; stitchedMedia?: unknown[] };
  const currentMedia = (input.stage === "RECEIVED" ? requestJson.receivedMedia : requestJson.stitchedMedia) ?? [];
  if (currentMedia.length + files.length > maxFiles) {
    throw new AppError(400, input.stage === "RECEIVED" ? `Upload one received-clothes photo per item (${maxFiles} total)` : `Upload one stitched-clothes photo per item (${maxFiles} total)`);
  }

  const uploaded = await Promise.all(
    files.map(async (file) => {
      if (fileKind(file) !== "image") throw new AppError(400, "Only photos are allowed for order proof");
      if (file.size > IMAGE_MAX_BYTES) throw new AppError(400, "Photos must be 5 MB or smaller");
      const result = await uploadBuffer(file, "image");
      return {
        url: result.secure_url,
        publicId: result.public_id,
        resourceType: "image" as const,
        bytes: result.bytes,
        format: result.format,
        originalName: file.originalname
      };
    })
  );

  const field = input.stage === "RECEIVED" ? "receivedMedia" : "stitchedMedia";
  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(request.id, {
    [field]: [...currentMedia, ...uploaded],
    $push: { timelineEvents: { status: `${input.stage}_PROOFS_UPLOADED`, description: `${uploaded.length} ${input.stage === "RECEIVED" ? "received-clothes" : "stitched-clothes"} proof photo(s) uploaded`, timestamp: new Date(), ...actorTimelineFields(req) } }
  }, { returnDocument: "after" });
  res.status(201).json({ data: await hydrateTailoringRequest(updatedRequest, req.user!.role === "TAILOR" ? req.user!.id : undefined) });
}

export async function deleteTailoringAuditMediaController(req: Request, res: Response) {
  const { url, stage } = req.body;
  if (!url || !stage) throw new AppError(400, "url and stage are required");

  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");

  const tailor = req.user!.role === "TAILOR" ? await TailorModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "TAILOR") {
    const acceptedQuote = await TailorQuoteModel.findOne({ requestId: request.id, tailorId: tailor?.id ?? "__none__", status: "ACCEPTED" });
    if (!acceptedQuote) throw new AppError(403, "Only the accepted tailor can modify order photos");
  }

  const field = stage === "RECEIVED" ? "receivedMedia" : "stitchedMedia";
  const requestJson = request.toJSON() as { receivedMedia?: any[]; stitchedMedia?: any[] };
  const currentMedia = (stage === "RECEIVED" ? requestJson.receivedMedia : requestJson.stitchedMedia) ?? [];
  const updatedMedia = currentMedia.filter((media: any) => media.url !== url);

  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(request.id, {
    [field]: updatedMedia,
    $push: { timelineEvents: { status: `${stage}_PROOF_REMOVED`, description: `${stage === "RECEIVED" ? "Received-clothes" : "Stitched-clothes"} proof photo removed`, timestamp: new Date(), ...actorTimelineFields(req) } }
  }, { returnDocument: "after" });
  res.status(200).json({ data: await hydrateTailoringRequest(updatedRequest, req.user!.role === "TAILOR" ? req.user!.id : undefined) });
}

export async function updateTailoringWorkStatusController(req: Request, res: Response) {
  const input = updateTailoringWorkStatusSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status !== "TAILOR_SELECTED") throw new AppError(400, "Only accepted price requests can be updated");

  const tailor = req.user!.role === "TAILOR" ? await TailorModel.findOne({ userId: req.user!.id }) : null;
  if (req.user!.role === "TAILOR") {
    const acceptedQuote = await TailorQuoteModel.findOne({ requestId: request.id, tailorId: tailor?.id ?? "__none__", status: "ACCEPTED" });
    if (!acceptedQuote) throw new AppError(403, "Only the accepted tailor can update this order");
  }

  if (["WORKING", "READY"].includes(input.status) && hasHomeMeasurementRequest(request)) {
    const measurementVisit = await MeasurementVisitModel.findOne({ requestId: request.id }).select("status").lean();
    if (!mayStartTailoring(request, measurementVisit?.status)) {
      throw new AppError(409, "Measurements must be submitted before tailoring can start. Ask an admin to allow tailoring without the measurement visit if an exception is required.");
    }
  }

  const requiredPhotos = requestItemCount(request);
  const receivedPhotoCount = request.receivedMedia?.length ?? 0;
  const stitchedPhotoCount = request.stitchedMedia?.length ?? 0;
  if (input.status === "WORKING" && receivedPhotoCount < requiredPhotos) {
    throw new AppError(409, `Upload received-clothes photo for item ${receivedPhotoCount + 1} of ${requiredPhotos} first`);
  }
  if (input.status === "READY") {
    if (receivedPhotoCount < requiredPhotos) throw new AppError(409, `Upload received-clothes photo for item ${receivedPhotoCount + 1} of ${requiredPhotos} first`);
    if (stitchedPhotoCount < requiredPhotos) throw new AppError(409, `Upload stitched-clothes photo for item ${stitchedPhotoCount + 1} of ${requiredPhotos} first`);
  }

  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(request.id, {
    workStatus: input.status,
    $push: { timelineEvents: { status: input.status === "READY" ? "READY_FOR_DELIVERY" : "STITCHING_STARTED", description: input.status === "READY" ? "Tailoring completed and clothes marked ready" : "Tailor started stitching", timestamp: new Date(), ...actorTimelineFields(req) } }
  }, { returnDocument: "after" });
  const acceptedQuote = await TailorQuoteModel.findOne({ requestId: request.id, status: "ACCEPTED" });
  if (updatedRequest) {
    const status = input.status === "READY" ? "READY_FOR_DELIVERY" : "STITCHING_STARTED";
    emitToCustomer(updatedRequest.customerId, "customer:order_status_updated", {
      requestId: updatedRequest.id,
      status,
      request: await hydrateTailoringRequest(updatedRequest)
    });
    if (acceptedQuote?.tailorId) emitToTailor(acceptedQuote.tailorId, "tailoring:work_status_updated", { requestId: updatedRequest.id, status, request: await hydrateTailoringRequest(updatedRequest) });
    await sendPushToUsers([updatedRequest.customerId], {
      title: input.status === "READY" ? "Order ready" : "Stitching started",
      body: input.status === "READY" ? "Your order is ready for delivery." : "The tailor has started working on your order.",
      data: {
        type: "TAILORING_WORK_STATUS",
        requestId: updatedRequest.id,
        status,
        screen: "trackOrder"
      },
      channelId: "customer-orders-v2",
      categoryId: "DARJI_ORDER",
      sound: "ding.mp3",
      actions: ["View Order"]
    });
  }
  if (input.status === "READY") {
    const earningTailor = acceptedQuote?.tailorId
      ? await TailorModel.findById(acceptedQuote.tailorId).select("userId")
      : null;
    const earningAmount = Number(updatedRequest?.quoteAmount ?? acceptedQuote?.price ?? 0);
    if (earningTailor?.userId && earningAmount > 0) {
      await creditOrderEarning({
        userId: earningTailor.userId,
        userType: "TAILOR",
        orderId: request.id,
        amount: earningAmount,
        remarks: `Tailor earning for order ${request.id.slice(0, 8).toUpperCase()}`,
        createdBy: "system"
      });
    }
    await TailoringRequestModel.findByIdAndUpdate(request.id, { orderStatus: "ready_for_delivery" });
    await createDeliveryRequestForTailoringRequest(request.id, "tailor_to_customer");
  }
  res.json({ data: await hydrateTailoringRequest(updatedRequest, req.user!.role === "TAILOR" ? req.user!.id : undefined) });
}

export async function updateTailoringMeasurementBypassController(req: Request, res: Response) {
  const input = measurementBypassSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (!hasHomeMeasurementRequest(request)) throw new AppError(409, "This order does not require a home measurement visit");
  if (request.workStatus !== "ACCEPTED") throw new AppError(409, "Measurement bypass can only be changed before tailoring starts");

  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(
    request.id,
    {
      $set: {
        allowTailoringWithoutMeasurementVisit: input.allowed,
        ...(input.allowed ? {
          measurementBypassAllowedAt: new Date(),
          measurementBypassAllowedBy: req.user!.id,
          measurementBypassReason: input.reason || "Allowed by admin"
        } : {})
      },
      ...(!input.allowed ? { $unset: { measurementBypassAllowedAt: "", measurementBypassAllowedBy: "", measurementBypassReason: "" } } : {}),
      $push: {
        timelineEvents: {
          status: input.allowed ? "MEASUREMENT_BYPASS_ALLOWED" : "MEASUREMENT_BYPASS_REVOKED",
          description: input.allowed ? "Admin allowed tailoring without a submitted measurement visit" : "Admin restored the submitted-measurement requirement",
          timestamp: new Date(),
          ...actorTimelineFields(req)
        }
      }
    },
    { returnDocument: "after" }
  );
  if (!updatedRequest) throw new AppError(404, "Tailoring request not found");
  const acceptedQuote = await TailorQuoteModel.findOne({ requestId: request.id, status: "ACCEPTED" }).select("tailorId");
  if (acceptedQuote?.tailorId) {
    emitToTailor(acceptedQuote.tailorId, "tailoring:measurement_bypass_updated", {
      requestId: request.id,
      allowed: input.allowed,
      request: await hydrateTailoringRequest(updatedRequest)
    });
  }
  emitToAdmins("tailoring:measurement_bypass_updated", { requestId: request.id, allowed: input.allowed });
  res.json({ data: await hydrateTailoringRequest(updatedRequest) });
}

export async function manuallyCompleteTailoringRequestController(req: Request, res: Response) {
  const { id } = req.params;
  const input = z.object({
    confirmDelivered: z.literal(true),
    confirmCodCollected: z.literal(true),
    collectedAmount: z.number().finite().nonnegative()
  }).parse(req.body);
  const request = await TailoringRequestModel.findById(String(id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status !== "TAILOR_SELECTED" || request.paymentMethod !== "COD") {
    throw new AppError(409, "Manual delivery reconciliation is only available for confirmed COD tailoring orders");
  }
  if (Math.abs(input.collectedAmount - Number(request.totalAmount ?? 0)) > 0.01) {
    throw new AppError(409, `The confirmed COD amount must match the order total of ₹${Number(request.totalAmount ?? 0).toFixed(0)}`);
  }

  const [pickupTask, acceptedQuote] = await Promise.all([
    DeliveryRequestModel.findOne({ orderId: request.id, type: "customer_to_tailor" }),
    TailorQuoteModel.findOne({ requestId: request.id, status: "ACCEPTED" })
  ]);
  if (!pickupTask?.assignedDeliveryPartnerId || !acceptedQuote) {
    throw new AppError(409, "The accepted tailor and assigned pickup delivery partner are required before reconciliation");
  }
  if (!pickupTask.pickupOtpVerifiedAt || !(pickupTask.clothPhotos?.length)) {
    throw new AppError(409, "Verified pickup OTP and at least one pickup photo are required before reconciliation");
  }
  const deliveryPartner = await DeliveryPartnerModel.findById(pickupTask.assignedDeliveryPartnerId);
  if (!deliveryPartner) throw new AppError(409, "The assigned delivery partner is no longer available");

  const now = new Date();
  const actor = actorTimelineFields(req);
  const reconciliationNote = "Admin reconciliation: business owner confirmed delivery to the customer by Darji Delivery and collection of the COD amount.";
  const pickupPayout = Number(pickupTask.finalPayout ?? pickupTask.estimatedPayout ?? pickupTask.estimatedEarnings ?? await deliveryTaskEstimatedEarnings(request, "customer_to_tailor"));
  const completedPickup = await DeliveryRequestModel.findOneAndUpdate(
    { _id: pickupTask.id, taskStatus: { $in: ["accepted", "picked_up", "delivered"] } },
    {
      $set: {
        taskStatus: "delivered",
        pickedUpAt: pickupTask.pickedUpAt ?? now,
        deliveredAt: pickupTask.deliveredAt ?? now,
        ...(!pickupTask.batchId ? { finalPayout: pickupPayout, estimatedPayout: pickupTask.estimatedPayout ?? pickupPayout } : {})
      },
      $push: { timelineEvents: { $each: [
        ...(pickupTask.taskStatus === "accepted" ? [{ status: "PICKED_UP", description: `Admin reconciliation: pickup completed by Darji Delivery. ${reconciliationNote}`, timestamp: now, ...actor }] : []),
        ...(pickupTask.taskStatus !== "delivered" ? [{ status: "DELIVERED", description: `Admin reconciliation: clothes delivered to tailor. ${reconciliationNote}`, timestamp: now, ...actor }] : [])
      ] } }
    },
    { returnDocument: "after" }
  );
  if (!completedPickup) throw new AppError(409, "The pickup task changed while reconciliation was in progress");
  if (!pickupTask.batchId && pickupPayout > 0) {
    await creditOrderEarning({
      userId: deliveryPartner.userId,
      userType: "DELIVERY_PARTNER",
      orderId: completedPickup.id,
      amount: pickupPayout,
      remarks: `Delivery earning for ${completedPickup.taskId ?? completedPickup.id}; manually reconciled completed order`,
      createdBy: "system"
    });
  }

  const tailor = await TailorModel.findById(acceptedQuote.tailorId);
  if (!tailor) throw new AppError(409, "The accepted tailor profile is unavailable");
  const estimatedEarnings = await deliveryTaskEstimatedEarnings(request, "tailor_to_customer");
  const existingFinalTask = await DeliveryRequestModel.findOne({ orderId: request.id, type: "tailor_to_customer" });
  const finalPayout = Number(existingFinalTask?.finalPayout ?? estimatedEarnings);
  const finalTaskTimeline = [
    { status: "TASK_CREATED", description: `Admin reconciliation: final delivery by Darji Delivery. ${reconciliationNote}`, timestamp: now, ...actor },
    { status: "ACCEPTED", description: "Final delivery completed by the assigned delivery partner.", timestamp: now, ...actor },
    { status: "PICKED_UP", description: "Tailor confirmed the finished clothes were handed to Darji Delivery.", timestamp: now, ...actor },
    { status: "COD_COLLECTED", description: `COD ₹${Number(request.totalAmount ?? 0).toFixed(0)} collected and confirmed by the business owner.`, timestamp: now, ...actor },
    { status: "DELIVERED", description: "Customer delivery manually reconciled by an administrator from the business owner's confirmation.", timestamp: now, ...actor }
  ];
  const finalTask = await DeliveryRequestModel.findOneAndUpdate(
    { orderId: request.id, type: "tailor_to_customer" },
    {
      $set: {
        tailorId: acceptedQuote.tailorId,
        customerId: request.customerId,
        deliveryType: DeliveryType.DROP,
        serviceLevel: pickupTask.serviceLevel ?? deliveryServiceLevel(request.urgency),
        deliveryRound: pickupTask.deliveryRound,
        roundAt: now,
        assignedArea: pickupTask.assignedArea,
        assignedDeliveryPartnerId: deliveryPartner.id,
        assignedDeliveryBoyId: deliveryPartner.id,
        taskStatus: "delivered",
        shift: pickupTask.shift,
        distanceMeters: pickupTask.distanceMeters,
        estimatedDistanceKm: pickupTask.estimatedDistanceKm,
        estimatedEarnings,
        estimatedPayout: estimatedEarnings,
        finalPayout,
        pickupAddress: pickupTask.dropAddress,
        dropAddress: pickupTask.pickupAddress,
        pickupLocation: pickupTask.dropLocation,
        dropLocation: pickupTask.pickupLocation,
        customerName: pickupTask.customerName,
        customerPhone: pickupTask.customerPhone,
        tailorName: pickupTask.tailorName,
        tailorPhone: pickupTask.tailorPhone,
        clothType: pickupTask.clothType,
        workType: pickupTask.workType,
        itemCount: pickupTask.itemCount,
        paymentMethod: "COD",
        paymentStatus: "PAID",
        totalAmount: Number(request.totalAmount ?? 0),
        cashCollectionRequired: true,
        cashCollected: true,
        cashCollectedAt: now,
        sampleProvided: pickupTask.sampleProvided,
        sampleMedia: pickupTask.sampleMedia,
        acceptedAt: pickupTask.acceptedAt ?? now,
        pickedUpAt: now,
        deliveredAt: now,
        manualCompletionAt: now,
        manualCompletionBy: req.user!.id,
        manualCompletionNote: reconciliationNote
      },
      ...(existingFinalTask?.taskStatus === "delivered" ? {} : { $push: { timelineEvents: { $each: finalTaskTimeline } } })
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );

  if (finalTask && finalPayout > 0) {
    await creditOrderEarning({
      userId: deliveryPartner.userId,
      userType: "DELIVERY_PARTNER",
      orderId: finalTask.id,
      amount: finalPayout,
      remarks: `Delivery earning for ${finalTask.taskId ?? finalTask.id}; manually reconciled completed delivery`,
      createdBy: "system"
    });
  }
  if (Number(request.quoteAmount ?? acceptedQuote.price ?? 0) > 0) {
    await creditOrderEarning({
      userId: tailor.userId,
      userType: "TAILOR",
      orderId: request.id,
      amount: Number(request.quoteAmount ?? acceptedQuote.price),
      remarks: `Tailor earning for order ${request.id.slice(0, 8).toUpperCase()}; manually reconciled completed delivery`,
      createdBy: "system"
    });
  }
  const submittedMeasurementVisit = await MeasurementVisitModel.findOne({ requestId: request.id, status: "SUBMITTED" }).sort({ submittedAt: 1 });
  if (submittedMeasurementVisit?.assignedTailorId && Number(submittedMeasurementVisit.visitPayout ?? 0) > 0) {
    const measurementTailor = await TailorModel.findById(submittedMeasurementVisit.assignedTailorId).select("userId");
    if (measurementTailor?.userId) {
      await creditOrderEarning({
        userId: measurementTailor.userId,
        userType: "TAILOR",
        orderId: submittedMeasurementVisit.id,
        amount: Number(submittedMeasurementVisit.visitPayout),
        remarks: `Measurement visit earning for order ${request.id.slice(0, 8).toUpperCase()}; manually reconciled completed delivery`,
        createdBy: "system"
      });
    }
  }

  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(
    request.id,
    {
      $set: { workStatus: "READY", orderStatus: "completed", paymentStatus: "PAID", deliveryType: DeliveryType.DROP, deliveryPartnerId: deliveryPartner.id, assignedDeliveryBoyId: deliveryPartner.id, manualCompletionAt: now, manualCompletionBy: req.user!.id, manualCompletionNote: reconciliationNote },
      $push: { timelineEvents: { $each: [
        { status: "READY_FOR_DELIVERY", description: "Admin reconciliation: tailor work completed before the confirmed customer delivery.", timestamp: now, ...actor },
        { status: "OUT_FOR_DELIVERY", description: "Admin reconciliation: Darji Delivery completed the final delivery.", timestamp: now, ...actor },
        { status: "ORDER_DELIVERED", description: reconciliationNote, timestamp: now, ...actor }
      ] } }
    },
    { returnDocument: "after" }
  );
  await PaymentModel.updateMany({ orderId: request.id, method: "COD", status: "PENDING", cashCorrectedAt: { $exists: false } }, { $set: { status: "PAID", paidAt: now } });
  const codTransaction = await TransactionModel.findOne({ orderId: request.id, category: "COD" }).lean();
  if (!codTransaction) {
    await TransactionModel.create({
      userId: request.customerId,
      entityType: "CUSTOMER",
      type: "CREDIT",
      category: "COD",
      amount: Number(request.totalAmount ?? 0),
      orderId: request.id,
      note: "COD collected by Darji Delivery and manually reconciled by admin"
    });
  }
  if (!updatedRequest) throw new AppError(404, "Tailoring request not found after reconciliation");

  emitToAdmins("delivery:task_updated", completedPickup.toJSON());
  emitToDeliveryPartner(deliveryPartner.id, "delivery:task_updated", completedPickup.toJSON());
  emitToAdmins("delivery:task_updated", finalTask?.toJSON());
  emitToDeliveryPartner(deliveryPartner.id, "delivery:task_updated", finalTask?.toJSON());
  emitToCustomer(request.customerId, "customer:delivery_status_updated", { taskId: finalTask?.id, orderId: request.id, tailoringRequestId: request.id, status: "completed", deliveryTask: finalTask?.toJSON(), manuallyReconciled: true });
  emitToTailor(acceptedQuote.tailorId, "tailoring:delivery_status_updated", { taskId: finalTask?.id, orderId: request.id, status: "completed", deliveryTask: finalTask?.toJSON(), manuallyReconciled: true });
  res.json({ data: await hydrateTailoringRequest(updatedRequest) });
}

export async function createTailoringRequestController(req: Request, res: Response) {
  const input = createTailoringRequestSchema.parse(req.body);
  if (req.user!.role === "CUSTOMER" && req.get("x-darji-client")?.trim().toLowerCase() === "customer-web") {
    const items = input.items ?? [input];
    const missingMediaIndex = items.findIndex((item) =>
      !item.media.some((file) => file.resourceType === "image" || file.resourceType === "video")
    );
    if (missingMediaIndex !== -1) {
      throw new AppError(400, `Upload at least one photo or video for clothing item ${missingMediaIndex + 1}.`);
    }
  }
  const isAdmin = req.user!.role === "ADMIN" || req.user!.role === "SUPER_ADMIN";
  const customerId = isAdmin && input.customerId ? input.customerId : req.user!.id;
  if (input.customerId && !isAdmin) throw new AppError(403, "Only an admin can create a request for another customer");
  const customer = await UserModel.findOne(tailoringRequestCustomerFilter(req.user!.role, customerId)).select("_id");
  if (!customer) throw new AppError(404, "Customer not found");
  await ensureDarjiCustomerId(customerId);
  const { customerId: _requestedCustomerId, ...requestInput } = input;
  const resolvedPickupLocation = input.pickupLocation ?? (isAdmin ? await geocodeAddress(input.pickupAddress) : undefined);
  const serviceAreaConfig = await getServiceAreaConfig();
  if (serviceAreaConfig.enabled) {
    if (!resolvedPickupLocation) {
      throw new AppError(400, "Select a pickup address with a map location so we can confirm service availability");
    }
    const availability = await checkServiceAvailability(resolvedPickupLocation.lat, resolvedPickupLocation.lng);
    if (!availability.serviceable) {
      throw new AppError(409, availability.message ?? "Darji is not available at this pickup address yet");
    }
  }
  const items = input.items?.length ? input.items : [{
    description: input.description,
    gender: input.gender,
    clothType: input.clothType,
    workType: input.workType,
    serviceCategory: input.serviceCategory,
    selectedWorkItems: input.selectedWorkItems,
    otherWorkDescription: input.otherWorkDescription,
    measurement: input.measurement,
    measurementNotes: input.measurementNotes,
    homeMeasurementBooked: input.homeMeasurementBooked,
    preferredMeasurementSlot: input.preferredMeasurementSlot,
    sampleProvided: input.sampleProvided,
    media: input.media,
    voiceNotes: input.voiceNotes,
    sampleMedia: input.sampleMedia,
    designMedia: input.designMedia
  }];
  const primary = items[0];
  const request = await TailoringRequestModel.create({
    ...requestInput,
    ...(resolvedPickupLocation ? { pickupLocation: resolvedPickupLocation } : {}),
    deliveryMode: deliveryModeFromUrgency(input.urgency),
    description: primary.description,
    gender: primary.gender,
    clothType: primary.clothType,
    workType: primary.workType,
    serviceCategory: primary.serviceCategory,
    selectedWorkItems: primary.selectedWorkItems,
    otherWorkDescription: primary.otherWorkDescription,
    measurement: primary.measurement,
    measurementNotes: primary.measurementNotes,
    homeMeasurementBooked: primary.homeMeasurementBooked,
    preferredMeasurementSlot: input.preferredMeasurementSlot ?? primary.preferredMeasurementSlot,
    sampleProvided: primary.sampleProvided,
    media: primary.media,
    voiceNotes: primary.voiceNotes,
    sampleMedia: primary.sampleMedia,
    designMedia: primary.designMedia,
    items,
    itemCount: items.length,
    customerId,
    timelineEvents: [{
      status: "REQUEST_CREATED",
      description: "Tailoring request created",
      timestamp: new Date(),
      ...actorTimelineFields(req)
    }]
  });

  emitTailoringEvent({ type: "REQUEST_CREATED", requestId: request.id });
  const verifiedTailors = await TailorModel.find({ verificationStatus: "VERIFIED", isAvailable: true }).select("userId");
  for (const tailor of verifiedTailors) emitToTailor(tailor.id, "tailoring:request_created", request.toJSON());
  void Promise.all(
    verifiedTailors.map((tailor) => sendNewRequestNotification({
      userId: tailor.userId,
      title: "New customer order",
      body: `${requestClothingLabel(request)}. Open the request to send a price.`,
      data: {
        type: "INCOMING_TAILORING_REQUEST",
        event: "tailoring:request_created",
        requestId: request.id,
        orderId: request.id,
        clothType: request.clothType,
        workType: request.workType,
        urgency: request.urgency,
        orderType: normalizeUrgency(request.urgency).includes("instant") ? "INSTANT" : normalizeUrgency(request.urgency).includes("express") ? "EXPRESS" : normalizeUrgency(request.urgency).includes("same") ? "SAME_DAY" : "STANDARD",
        customerName: "Customer",
        pickupAddress: request.pickupAddress,
        screen: "requestDetails"
      },
      sound: "requests.mp3"
    }))
  ).catch((error) => {
    console.error("[request] new-order notifications failed", { requestId: request.id, error });
  });
  res.status(201).json({ data: request });
}

export async function watchTailoringRequestsController(req: Request, res: Response) {
  const parsedAfter = Number(req.query.after);
  const afterId = Number.isFinite(parsedAfter) ? parsedAfter : latestTailoringEventId();
  const tailor = req.user!.role === "TAILOR" ? await TailorModel.findOne({ userId: req.user!.id }) : null;
  const events = await waitForTailoringEvents(afterId, tailor?.id, 5 * 60 * 1000);
  const cursor = events.at(-1)?.id ?? latestTailoringEventId();

  res.setHeader("Cache-Control", "no-store");
  res.json({ data: { cursor, events } });
}

export async function listTailoringRequestsController(req: Request, res: Response) {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const where: Record<string, unknown> = {};

  if (req.user!.role === "CUSTOMER") {
    where.customerId = req.user!.id;
  } else if (req.user!.role === "TAILOR") {
    const tailor = await TailorModel.findOne({ userId: req.user!.id }).select("_id isAvailable");
    if ((!status || status === "QUOTE_REQUESTED") && !tailor?.isAvailable) {
      res.json({ data: [] });
      return;
    }
    if (status && status !== "QUOTE_REQUESTED") {
      const ownQuotes = await TailorQuoteModel.find({
        tailorId: tailor?.id ?? "__none__",
        ...(status === "CANCELLED" ? {} : { status: { $in: ["ACCEPTED", "RESERVED"] } })
      }).select("_id");
      where.selectedQuoteId = { $in: ownQuotes.map((quote) => quote.id) };
      where.status = status;
    } else {
      where.status = "QUOTE_REQUESTED";
    }
  } else if (status) {
    where.status = status;
  }

  const requests = await TailoringRequestModel.find(where).sort({ createdAt: -1 }).limit(100);
  const milestones = await deliveryMilestonesForRequests(requests.map((request) => request.id));
  res.json({ data: await Promise.all(requests.map((request) => hydrateTailoringRequest(request, req.user!.role === "TAILOR" ? req.user!.id : undefined, milestones.get(request.id)))) });
}

export async function getTailoringRequestController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");
  if (req.user!.role === "TAILOR" && request.status !== "QUOTE_REQUESTED") {
    const tailor = await TailorModel.findOne({ userId: req.user!.id }).select("_id");
    const ownQuote = await TailorQuoteModel.findOne({ requestId: request.id, tailorId: tailor?.id ?? "__none__" }).select("_id");
    const ownMeasurementVisit = tailor
      ? await MeasurementVisitModel.findOne({
          requestId: request.id,
          $or: [
            { stitchingTailorId: tailor.id },
            { offeredTailorId: tailor.id },
            { assignedTailorId: tailor.id }
          ]
        }).select("_id")
      : null;
    if (!ownQuote && !ownMeasurementVisit) throw new AppError(403, "Forbidden");
  }
  const milestones = await deliveryMilestonesForRequests([request.id]);
  res.json({ data: await hydrateTailoringRequest(request, req.user!.role === "TAILOR" ? req.user!.id : undefined, milestones.get(request.id)) });
}

export async function createTailorQuoteController(req: Request, res: Response) {
  const input = createTailorQuoteSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status !== "QUOTE_REQUESTED") throw new AppError(400, "This request is not accepting quotes");

  const window = urgencyWindow(request.urgency);
  if (window.mode === "hours") {
    if (!input.estimatedHours || input.estimatedHours < window.min || input.estimatedHours > window.max) {
      throw new AppError(400, `Instant delivery quotes must be between ${window.min} and ${window.max} hours`);
    }
    if (input.estimatedDays !== 1) {
      throw new AppError(400, "Instant delivery quotes should keep the day value at 1 and use hours for ETA");
    }
  } else if (input.estimatedDays < window.min || input.estimatedDays > window.max) {
    throw new AppError(400, `This urgency allows only ${window.min}${window.min === window.max ? "" : `-${window.max}`} day quote(s)`);
  }

  const tailor = await TailorModel.findOneAndUpdate(
    { userId: req.user!.id },
    { $setOnInsert: { userId: req.user!.id, shopName: "Darji Tailor", specialization: [] } },
    { upsert: true, returnDocument: "after" }
  );
  if (!tailor.isAvailable) throw new AppError(400, "Go online before sending quotes");

  const existingQuote = await TailorQuoteModel.exists({ requestId: request.id, tailorId: tailor.id });
  if (existingQuote) throw new AppError(409, "Quote already submitted.");

  let quote;
  try {
    quote = await TailorQuoteModel.create({
      requestId: request.id,
      tailorId: tailor.id,
      price: input.price,
      serviceLevel: deliveryModeFromUrgency(request.urgency),
      estimatedDays: input.estimatedDays,
      estimatedHours: input.estimatedHours,
      message: input.message,
      status: "SUBMITTED"
    });
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
      throw new AppError(409, "Quote already submitted.");
    }
    throw error;
  }

  await sendQuoteReceivedNotification({
    userId: request.customerId,
    title: "New quote received",
    body: `${tailor.shopName} quoted Rs.${input.price} with an estimate of ${quoteEtaLabel(input)}.`,
    data: { type: "QUOTE_RECEIVED", requestId: request.id, orderId: request.id, screen: "orderDetails" }
  });

  const hydratedQuote = await hydrateTailorQuote(quote);
  await TailoringRequestModel.findByIdAndUpdate(request.id, {
    lastQuoteSentAt: new Date(),
    $push: { timelineEvents: { status: "QUOTE_RECEIVED", description: `${tailor.shopName} submitted a quote`, timestamp: new Date(), ...actorTimelineFields(req) } }
  });
  emitToCustomer(request.customerId, "customer:quote_received", { requestId: request.id, quote: hydratedQuote });
  emitToAdmins("tailoring:quote_received", { requestId: request.id, quote: hydratedQuote });
  await resolveOperationalAlert(`NO_QUOTE:${request.id}`);

  res.status(201).json({ data: quote });
}

export async function listTailorQuotesController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");

  const where: Record<string, unknown> = { requestId: request.id };
  if (req.user!.role === "TAILOR") {
    const tailor = await TailorModel.findOne({ userId: req.user!.id });
    where.tailorId = tailor?.id ?? "__none__";
  }

  const quotes = await TailorQuoteModel.find(where).sort({ price: 1, createdAt: 1 });
  res.json({ data: await Promise.all(quotes.map((quote) => hydrateTailorQuote(quote))) });
}

export async function deleteOwnTailorQuoteController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (request.status !== "QUOTE_REQUESTED") throw new AppError(409, "Quotes cannot be deleted after the customer starts selecting or confirming an order");
  const tailor = await TailorModel.findOne({ userId: req.user!.id }).select("_id shopName");
  if (!tailor) throw new AppError(404, "Tailor profile not found");
  const quote = await TailorQuoteModel.findOne({ _id: String(req.params.quoteId), requestId: request.id, tailorId: tailor.id });
  if (!quote) throw new AppError(404, "Quote not found");
  if (!mayDeleteOwnTailorQuote(request.status, quote.status)) throw new AppError(409, "Only a submitted quote that has not been selected can be deleted");

  const deleted = await TailorQuoteModel.deleteOne({ _id: quote.id, status: "SUBMITTED" });
  if (deleted.deletedCount !== 1) throw new AppError(409, "This quote was selected or changed before it could be deleted");
  await TailoringRequestModel.findByIdAndUpdate(request.id, {
    $push: { timelineEvents: { status: "QUOTE_WITHDRAWN", description: `${tailor.shopName} withdrew a submitted quote`, timestamp: new Date(), ...actorTimelineFields(req) } }
  });
  emitToCustomer(request.customerId, "customer:quote_withdrawn", { requestId: request.id, quoteId: quote.id });
  emitToAdmins("tailoring:quote_withdrawn", { requestId: request.id, quoteId: quote.id, tailorId: tailor.id });
  res.json({ data: { deleted: true, requestId: request.id, quoteId: quote.id } });
}

export async function alertNoQuoteWaitController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");

  const quoteCount = await TailorQuoteModel.countDocuments({ requestId: request.id, status: { $in: ["SUBMITTED", "RESERVED", "ACCEPTED"] } });
  if (quoteCount > 0) {
    await resolveOperationalAlert(`NO_QUOTE:${request.id}`);
    return res.json({ data: { alerted: false, quoteCount } });
  }

  const customer = await UserModel.findById(request.customerId).select("name phone");
  const waitingSeconds = Math.max(0, Math.floor((Date.now() - new Date(request.createdAt).getTime()) / 1000));
  const alert = await upsertOperationalAlert({
    type: "NO_QUOTE",
    severity: "WARNING",
    title: "Customer waiting for tailor",
    message: `${request.clothType} request has crossed the customer wait timer without a tailor quote.`,
    dedupeKey: `NO_QUOTE:${request.id}`,
    entityType: "tailoring_request",
    entityId: request.id,
    customerId: request.customerId,
    customerName: customer?.name ?? undefined,
    customerPhone: customer?.phone ?? undefined,
    metadata: {
      requestId: request.id,
      service: request.workType,
      garment: request.clothType,
      location: request.pickupAddress,
      requestTime: request.createdAt,
      waitingSeconds,
      source: "customer_wait_progress"
    },
    sendEmail: true
  });

  emitToAdmins("operational_alert:new", alert?.toJSON?.() ?? alert);
  return res.json({ data: { alerted: true, alert } });
}

export async function startTailoringCheckoutController(req: Request, res: Response) {
  const input = checkoutTailoringRequestSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");
  if (request.status === "CANCELLED") throw new AppError(409, "Cancelled requests cannot be confirmed");
  if (request.status === "TAILOR_SELECTED") {
    if (String(request.selectedQuoteId ?? "") !== input.quoteId) {
      throw new AppError(409, "This request is already confirmed with another tailor");
    }
    const [confirmedRequest, confirmedQuote] = await Promise.all([
      hydrateTailoringRequest(request),
      hydrateTailorQuote(await TailorQuoteModel.findById(request.selectedQuoteId))
    ]);
    res.json({
      data: {
        mode: request.paymentMethod === "COD" ? "cod" : "confirmed",
        request: confirmedRequest,
        quote: confirmedQuote
      }
    });
    return;
  }

  const storedMeasurementSlot = String(
    request.preferredMeasurementSlot ??
    request.items?.find((item) => item.homeMeasurementBooked && item.preferredMeasurementSlot)?.preferredMeasurementSlot ??
    ""
  ).trim();
  const preferredMeasurementSlot = input.preferredMeasurementSlot ?? storedMeasurementSlot;
  const hasHomeMeasurement = Boolean(request.homeMeasurementBooked || request.items?.some((item) => item.homeMeasurementBooked));
  if (hasHomeMeasurement && !preferredMeasurementSlot) {
    throw new AppError(400, "Select a measurement visit time slot before confirming this order");
  }

  const quote = await TailorQuoteModel.findOne({ _id: input.quoteId, requestId: request.id });
  if (!quote) throw new AppError(404, "Quote not found");
  const currentDeliveryMode = deliveryModeFromUrgency(request.urgency);
  if (quote.serviceLevel && quote.serviceLevel !== currentDeliveryMode) {
    throw new AppError(409, "Delivery type changed after this quote was submitted. Please request fresh quotes.");
  }
  const itemCount = requestItemCount(request);
  const tailoringSubtotal = Number(quote.price);

  const expectedPlatformFee = getPlatformFee(tailoringSubtotal);
  const expectedSmallOrderFee = getSmallOrderFee(tailoringSubtotal);
  const fixedDeliveryFee = customerDeliveryCharge(currentDeliveryMode, 0).deliveryFee;
  const hasLockedDeliveryFee = String(request.selectedQuoteId ?? "") === String(quote.id)
    && request.deliveryFeeLockedAt
    && Number(request.deliveryFee) === fixedDeliveryFee;
  let lockedDelivery;
  if (hasLockedDeliveryFee) {
    lockedDelivery = {
      oneWayDistanceMeters: Number(request.customerToTailorDistanceMeters ?? 0),
      totalChargeableDistanceMeters: Number(request.totalChargeableDistanceMeters ?? 0),
      deliveryFee: Number(request.deliveryFee ?? 0)
    };
  } else {
    const selectedTailor = await TailorModel.findById(quote.tailorId);
    const selectedTailorJson = selectedTailor?.toJSON() as Record<string, unknown> | undefined;
    const checkoutPoints = await customerAndTailorPoints(request, selectedTailorJson);
    const customerToTailorDistanceMeters = checkoutPoints.customerPoint && checkoutPoints.tailorPoint
      ? await roadDistanceMeters(checkoutPoints.customerPoint, checkoutPoints.tailorPoint)
      : 0;
    lockedDelivery = customerDeliveryCharge(currentDeliveryMode, customerToTailorDistanceMeters);
  }
  const expectedDeliveryFee = lockedDelivery.deliveryFee;
  const expectedHomeMeasurementFee = hasHomeMeasurement ? measurementVisitFee(lockedDelivery.oneWayDistanceMeters) : 0;
  const enforceClientCheckoutTotals = env.ENFORCE_CLIENT_CHECKOUT_TOTALS;

  if (enforceClientCheckoutTotals && Math.abs(input.deliveryFee - expectedDeliveryFee) > 1) {
    throw new AppError(400, `Delivery fee mismatch. Expected: ₹${expectedDeliveryFee}`);
  }

  if (enforceClientCheckoutTotals && Math.abs(input.platformFee - expectedPlatformFee) > 1) {
    throw new AppError(400, `Platform fee mismatch. Expected: ₹${expectedPlatformFee}`);
  }
  if (enforceClientCheckoutTotals && Math.abs(input.smallOrderFee - expectedSmallOrderFee) > 1) {
    throw new AppError(400, `Small order fee mismatch. Expected: ₹${expectedSmallOrderFee}`);
  }
  if (enforceClientCheckoutTotals && Math.abs(input.homeMeasurementFee - expectedHomeMeasurementFee) > 1) {
    throw new AppError(400, `Home measurement fee mismatch. Expected: ₹${expectedHomeMeasurementFee}`);
  }

  const subtotalBeforeDiscount = tailoringSubtotal + expectedDeliveryFee + expectedPlatformFee + expectedSmallOrderFee + expectedHomeMeasurementFee;
  let discountAmount = 0;
  let couponCode: string | undefined;
  let couponId: string | undefined;
  let couponBenefitType: string | undefined;
  let couponDiscountComponent: string | undefined;
  if (input.couponCode) {
    const validated = await validateCoupon(input.couponCode, {
      customerId: request.customerId,
      currentOrderId: request.id,
      orderType: "TAILORING",
      paymentMethod: input.paymentMethod,
      deliveryMode: currentDeliveryMode,
      pricing: {
        orderSubtotal: tailoringSubtotal,
        deliveryFee: expectedDeliveryFee,
        platformFee: expectedPlatformFee,
        smallOrderFee: expectedSmallOrderFee,
        homeMeasurementFee: expectedHomeMeasurementFee
      }
    });
    couponId = validated.coupon.id;
    couponCode = validated.coupon.code;
    discountAmount = validated.discount;
    couponBenefitType = validated.benefit.benefitType;
    couponDiscountComponent = validated.benefit.affectedComponent;
  }
  const payableAmount = Number(Math.max(subtotalBeforeDiscount - discountAmount, 0).toFixed(2));
  if (enforceClientCheckoutTotals && Math.abs(input.totalAmount - payableAmount) > 1) throw new AppError(400, "Checkout total changed. Refresh cart and try again.");

  if (couponId) await reserveCouponUsage({
    couponId,
    customerId: request.customerId,
    orderId: request.id,
    orderType: "TAILORING",
    discountAmount,
    benefitType: couponBenefitType!,
    affectedComponent: couponDiscountComponent!
  });

  await TailorQuoteModel.updateMany({ requestId: request.id, _id: { $ne: quote.id }, status: "RESERVED" }, { status: "SUBMITTED" });
  await TailorQuoteModel.findByIdAndUpdate(quote.id, { status: input.paymentMethod === "COD" ? "ACCEPTED" : "RESERVED" });

  await TailoringRequestModel.findByIdAndUpdate(request.id, {
    status: input.paymentMethod === "COD" ? "TAILOR_SELECTED" : "PAYMENT_PENDING",
    ...(input.paymentMethod === "COD" ? { $unset: { paymentPendingAt: 1 } } : { paymentPendingAt: new Date() }),
    selectedQuoteId: quote.id,
    paymentMethod: input.paymentMethod,
    paymentStatus: "PENDING",
    quoteAmount: tailoringSubtotal,
    deliveryFee: expectedDeliveryFee,
    deliveryMode: currentDeliveryMode,
    customerToTailorDistanceMeters: lockedDelivery.oneWayDistanceMeters,
    totalChargeableDistanceMeters: lockedDelivery.totalChargeableDistanceMeters,
    deliveryFeeLockedAt: new Date(),
    platformFee: expectedPlatformFee,
    smallOrderFee: expectedSmallOrderFee,
    homeMeasurementFee: expectedHomeMeasurementFee,
    ...(preferredMeasurementSlot ? { preferredMeasurementSlot } : {}),
    couponCode,
    discountAmount,
    couponBenefitType,
    couponDiscountComponent,
    itemCount,
    additionalItems: input.additionalItems,
    totalAmount: payableAmount,
    orderStatus: input.paymentMethod === "COD" ? "tailor_accepted" : "payment_pending",
    $push: {
      timelineEvents: {
        status: input.paymentMethod === "COD" ? "ORDER_CONFIRMING" : "PAYMENT_PENDING",
        description: input.paymentMethod === "COD" ? "COD order confirmation started" : "Tailor quote selected and payment started",
        timestamp: new Date(),
        ...actorTimelineFields(req)
      }
    }
  });

  if (input.paymentMethod === "COD") {
    await PaymentModel.create({ orderId: request.id, method: "COD", amount: payableAmount, status: "PENDING" });
    res.json({ data: { mode: "cod", ...(await finalizeTailoringRequestConfirmation(request.id, quote.id, "COD", "PENDING", {
      deliveryFee: expectedDeliveryFee,
      deliveryMode: currentDeliveryMode,
      customerToTailorDistanceMeters: lockedDelivery.oneWayDistanceMeters,
      totalChargeableDistanceMeters: lockedDelivery.totalChargeableDistanceMeters,
      platformFee: expectedPlatformFee,
      smallOrderFee: expectedSmallOrderFee,
      homeMeasurementFee: expectedHomeMeasurementFee,
      additionalItems: input.additionalItems,
      couponCode,
      discountAmount,
      totalAmount: payableAmount
    })) } });
    return;
  }

  if (input.adminQr) {
    if (req.user!.role !== "ADMIN" && req.user!.role !== "SUPER_ADMIN") {
      throw new AppError(403, "Only an admin can generate an assisted-payment QR");
    }
    if (input.paymentMethod !== "UPI") {
      throw new AppError(400, "Assisted-payment QR is available only for UPI");
    }
    const razorpayPaymentLink = await createRazorpayPaymentLink({
      amount: payableAmount,
      requestId: request.id,
      description: requestItemCount(request) === 1 ? `${request.workType} - ${request.clothType}` : `${requestItemCount(request)} clothing items`
    });
    await PaymentModel.create({ orderId: request.id, method: "UPI", amount: payableAmount, status: "PENDING", providerRef: razorpayPaymentLink.id });
    res.json({
      data: {
        mode: "admin_qr",
        request: await hydrateTailoringRequest(await TailoringRequestModel.findById(request.id)),
        quote: await hydrateTailorQuote(quote),
        razorpayQr: {
          id: razorpayPaymentLink.id,
          imageUrl: razorpayPaymentLink.imageUrl,
          paymentUrl: razorpayPaymentLink.short_url,
          amount: razorpayPaymentLink.amount,
          currency: razorpayPaymentLink.currency,
          closeBy: razorpayPaymentLink.expire_by
        }
      }
    });
    return;
  }

  if (env.RAZORPAY_KEY_ID?.startsWith("rzp_test_")) {
    await PaymentModel.create({
      orderId: request.id,
      method: input.paymentMethod,
      amount: payableAmount,
      status: "PAID",
      paidAt: new Date(),
      providerRef: `test_auto_${request.id}`
    });
    res.json({
      data: {
        mode: "test",
        testMode: true,
        ...(await finalizeTailoringRequestConfirmation(request.id, quote.id, input.paymentMethod, "PAID", {
          deliveryFee: expectedDeliveryFee,
          deliveryMode: currentDeliveryMode,
          customerToTailorDistanceMeters: lockedDelivery.oneWayDistanceMeters,
          totalChargeableDistanceMeters: lockedDelivery.totalChargeableDistanceMeters,
          platformFee: expectedPlatformFee,
          smallOrderFee: expectedSmallOrderFee,
          homeMeasurementFee: expectedHomeMeasurementFee,
          additionalItems: input.additionalItems,
          couponCode,
          discountAmount,
          totalAmount: payableAmount
        }))
      }
    });
    return;
  }

  const razorpayOrder = await createRazorpayOrder({
    amount: payableAmount,
    receipt: `darji-${request.id.slice(0, 12)}`,
    notes: {
      requestId: request.id,
      quoteId: quote.id,
      paymentMethod: input.paymentMethod
    }
  });
  await PaymentModel.create({ orderId: request.id, method: input.paymentMethod, amount: payableAmount, status: "PENDING", providerRef: razorpayOrder.id });

  const customer = await UserModel.findById(request.customerId).select("name phone");
  res.json({
    data: {
      mode: "online",
      request: await hydrateTailoringRequest(await TailoringRequestModel.findById(request.id)),
      quote: await hydrateTailorQuote(quote),
      razorpay: {
        keyId: env.RAZORPAY_KEY_ID,
        orderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        name: "Darji",
        description: requestItemCount(request) === 1 ? `${request.workType} - ${request.clothType}` : `${requestItemCount(request)} clothing items`,
        prefill: {
          name: customer?.name ?? "Darji Customer",
          contact: customer?.phone ?? ""
        }
      }
    }
  });
}

export async function verifyTailoringCheckoutController(req: Request, res: Response) {
  const input = verifyCheckoutSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");
  if (!request.selectedQuoteId) throw new AppError(409, "No quote is reserved for this request");
  if (!request.paymentMethod || request.paymentMethod === "COD") throw new AppError(409, "This request is not waiting for online payment");

  assertRazorpayConfigured();
  const expectedSignature = createHmac("sha256", env.RAZORPAY_KEY_SECRET!).update(`${input.razorpay_order_id}|${input.razorpay_payment_id}`).digest("hex");
  if (!otpMatches(input.razorpay_signature, expectedSignature)) {
    throw new AppError(400, "Payment signature verification failed");
  }

  const payment = await PaymentModel.findOne({
    orderId: request.id,
    method: request.paymentMethod,
    providerRef: input.razorpay_order_id,
    status: "PENDING"
  }).sort({ createdAt: -1 });
  if (!payment) throw new AppError(404, "Pending payment record not found");

  await PaymentModel.findByIdAndUpdate(payment.id, { status: "PAID", paidAt: new Date() });
  res.json({
    data: await finalizeTailoringRequestConfirmation(
      request.id,
      request.selectedQuoteId,
      request.paymentMethod as "ONLINE" | "UPI",
      "PAID",
      {
        deliveryFee: Number(request.deliveryFee ?? 0),
        deliveryMode: request.deliveryMode ?? deliveryModeFromUrgency(request.urgency),
        customerToTailorDistanceMeters: Number(request.customerToTailorDistanceMeters ?? 0),
        totalChargeableDistanceMeters: Number(request.totalChargeableDistanceMeters ?? 0),
        platformFee: Number(request.platformFee ?? 0),
        smallOrderFee: Number(request.smallOrderFee ?? 0),
        homeMeasurementFee: Number(request.homeMeasurementFee ?? 0),
        additionalItems: Array.isArray(request.additionalItems) ? request.additionalItems : [],
        couponCode: request.couponCode ?? undefined,
        discountAmount: Number(request.discountAmount ?? 0),
        totalAmount: Number(request.totalAmount ?? payment.amount)
      }
    )
  });
}

export async function recoverTailoringCheckoutController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");
  if (!request.selectedQuoteId) throw new AppError(409, "No quote is reserved for this request");
  if (!request.paymentMethod || request.paymentMethod === "COD") throw new AppError(409, "This request is not waiting for online payment");

  const paidPayment = await PaymentModel.findOne({
    orderId: request.id,
    method: request.paymentMethod,
    status: "PAID"
  }).sort({ paidAt: -1, updatedAt: -1 });

  if (paidPayment) {
    const result = request.status === "TAILOR_SELECTED"
      ? {
          request: await hydrateTailoringRequest(request),
          quote: await hydrateTailorQuote(await TailorQuoteModel.findById(request.selectedQuoteId)),
          deliveryRequest: await DeliveryRequestModel.findOne({ orderId: request.id }).sort({ createdAt: -1 })
        }
      : await finalizeTailoringRequestConfirmation(
          request.id,
          request.selectedQuoteId,
          request.paymentMethod as "ONLINE" | "UPI",
          "PAID",
          {
            deliveryFee: Number(request.deliveryFee ?? 0),
            deliveryMode: request.deliveryMode ?? deliveryModeFromUrgency(request.urgency),
            customerToTailorDistanceMeters: Number(request.customerToTailorDistanceMeters ?? 0),
            totalChargeableDistanceMeters: Number(request.totalChargeableDistanceMeters ?? 0),
            platformFee: Number(request.platformFee ?? 0),
            smallOrderFee: Number(request.smallOrderFee ?? 0),
            homeMeasurementFee: Number(request.homeMeasurementFee ?? 0),
            additionalItems: Array.isArray(request.additionalItems) ? request.additionalItems : [],
            couponCode: request.couponCode ?? undefined,
            discountAmount: Number(request.discountAmount ?? 0),
            totalAmount: Number(request.totalAmount ?? paidPayment.amount)
          }
        );
    res.json({ data: { status: "paid", ...result } });
    return;
  }

  const pendingPayment = await PaymentModel.findOne({
    orderId: request.id,
    method: request.paymentMethod,
    status: { $in: ["PENDING", "FAILED"] }
  }).sort({ createdAt: -1 });

  if (!pendingPayment?.providerRef) {
    res.json({ data: { status: "pending", message: "No pending Razorpay order was found for this checkout." } });
    return;
  }

  const paymentLink = pendingPayment.providerRef.startsWith("plink_")
    ? await fetchRazorpayPaymentLink(pendingPayment.providerRef)
    : undefined;
  const razorpayPayments = paymentLink
    ? undefined
    : pendingPayment.providerRef.startsWith("qr_")
      ? await fetchRazorpayQrPayments(pendingPayment.providerRef)
      : await fetchRazorpayOrderPayments(pendingPayment.providerRef);
  const providerPayments = paymentLink
    ? (paymentLink.payments ?? []).map((payment) => ({
        id: payment.payment_id ?? paymentLink.id,
        status: payment.status,
        captured: String(payment.status ?? "").toLowerCase() === "captured",
        amount: payment.amount,
        currency: paymentLink.currency
      }))
    : (razorpayPayments?.items ?? []);
  const capturedPayment = providerPayments.find((payment) => String(payment.status ?? "").toLowerCase() === "captured" || payment.captured === true)
    ?? (String(paymentLink?.status ?? "").toLowerCase() === "paid"
      ? { id: paymentLink!.id, status: "captured", captured: true, amount: paymentLink!.amount, currency: paymentLink!.currency }
      : undefined);

  if (capturedPayment) {
    const expectedAmountPaise = Math.round(Number(pendingPayment.amount) * 100);
    const capturedAmount = Number(capturedPayment.amount);
    const capturedCurrency = String(capturedPayment.currency ?? paymentLink?.currency ?? "INR").toUpperCase();
    const capturedOrderId = "order_id" in capturedPayment ? capturedPayment.order_id : undefined;
    const orderIdMatches = !capturedOrderId || capturedOrderId === pendingPayment.providerRef;
    if (!orderIdMatches || !Number.isFinite(capturedAmount) || capturedAmount !== expectedAmountPaise || capturedCurrency !== "INR") {
      console.error("[checkout] captured Razorpay payment does not match checkout", {
        requestId: request.id,
        providerOrderId: pendingPayment.providerRef,
        expectedAmountPaise,
        capturedAmount,
        capturedCurrency,
        orderIdMatches
      });
      res.json({ data: { status: "pending", message: "Razorpay reported a payment that does not match this order. Please contact support before retrying." } });
      return;
    }
  }

  if (!capturedPayment) {
    const paymentLinkStatus = String(paymentLink?.status ?? "").toLowerCase();
    const hasFailedPayment = (providerPayments.length > 0 && providerPayments.every((payment) => String(payment.status ?? "").toLowerCase() === "failed"))
      || paymentLinkStatus === "cancelled"
      || paymentLinkStatus === "expired";
    if (hasFailedPayment) await PaymentModel.findByIdAndUpdate(pendingPayment.id, { status: "FAILED" });
    res.json({
      data: {
        status: hasFailedPayment ? "failed" : "pending",
        message: hasFailedPayment ? "Razorpay reported this payment as failed." : "Razorpay has not confirmed this payment yet."
      }
    });
    return;
  }

  await PaymentModel.findByIdAndUpdate(pendingPayment.id, { status: "PAID", paidAt: new Date() });
  const result = await finalizeTailoringRequestConfirmation(
    request.id,
    request.selectedQuoteId,
    request.paymentMethod as "ONLINE" | "UPI",
    "PAID",
    {
      deliveryFee: Number(request.deliveryFee ?? 0),
      deliveryMode: request.deliveryMode ?? deliveryModeFromUrgency(request.urgency),
      customerToTailorDistanceMeters: Number(request.customerToTailorDistanceMeters ?? 0),
      totalChargeableDistanceMeters: Number(request.totalChargeableDistanceMeters ?? 0),
      platformFee: Number(request.platformFee ?? 0),
      smallOrderFee: Number(request.smallOrderFee ?? 0),
      homeMeasurementFee: Number(request.homeMeasurementFee ?? 0),
      additionalItems: Array.isArray(request.additionalItems) ? request.additionalItems : [],
      couponCode: request.couponCode ?? undefined,
      discountAmount: Number(request.discountAmount ?? 0),
      totalAmount: Number(request.totalAmount ?? pendingPayment.amount)
    }
  );
  res.json({ data: { status: "paid", ...result } });
}

export async function razorpayWebhookController(req: Request, res: Response) {
  const secret = env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[checkout] Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not configured");
    res.status(503).json({ message: "Razorpay webhook is not configured" });
    return;
  }

  const signature = req.header("x-razorpay-signature") ?? "";
  const rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
  if (!rawBody || !signature) {
    res.status(400).json({ message: "Invalid Razorpay webhook request" });
    return;
  }
  const expectedSignature = createHmac("sha256", secret).update(rawBody).digest("hex");
  if (!otpMatches(signature, expectedSignature)) {
    res.status(400).json({ message: "Invalid Razorpay webhook signature" });
    return;
  }

  let event: {
    event?: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; status?: string; amount?: number; currency?: string } };
      order?: { entity?: { id?: string; status?: string } };
    };
  };
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    res.status(400).json({ message: "Invalid Razorpay webhook payload" });
    return;
  }

  const paymentEvent = event.payload?.payment?.entity;
  const eventName = String(event.event ?? "");
  const supportedCapture = eventName === "payment.captured" || eventName === "order.paid";
  if (supportedCapture && paymentEvent?.order_id) {
    const paymentStatus = String(paymentEvent.status ?? "").toLowerCase();
    if (paymentStatus && paymentStatus !== "captured") {
      console.warn("[checkout] ignoring order.paid webhook without a captured payment", { event: eventName, orderId: paymentEvent.order_id });
      res.json({ received: true });
      return;
    }

    const payment = await PaymentModel.findOne({
      providerRef: paymentEvent.order_id,
      method: { $in: ["ONLINE", "UPI"] },
      status: { $in: ["PENDING", "FAILED", "PAID"] }
    }).sort({ createdAt: -1 });
    if (!payment) {
      console.error("[checkout] captured Razorpay payment has no matching pending record", {
        paymentId: paymentEvent.id,
        providerOrderId: paymentEvent.order_id
      });
      res.json({ received: true });
      return;
    }

    const amountMatches = Number(paymentEvent.amount) === Math.round(Number(payment.amount) * 100);
    const currencyMatches = String(paymentEvent.currency ?? "INR").toUpperCase() === "INR";
    if (!amountMatches || !currencyMatches) {
      console.error("[checkout] captured Razorpay webhook amount does not match checkout", {
        paymentId: paymentEvent.id,
        providerOrderId: paymentEvent.order_id,
        expectedAmountPaise: Math.round(Number(payment.amount) * 100),
        receivedAmountPaise: paymentEvent.amount,
        receivedCurrency: paymentEvent.currency
      });
      res.json({ received: true });
      return;
    }

    if (payment.status !== "PAID") {
      const claimedPayment = await PaymentModel.findOneAndUpdate(
        { _id: payment.id, status: { $in: ["PENDING", "FAILED"] } },
        { status: "PAID", paidAt: new Date() },
        { returnDocument: "after" }
      );
      if (!claimedPayment) {
        res.json({ received: true });
        return;
      }
    }

    const request = await TailoringRequestModel.findById(payment.orderId);
    if (!request) {
      console.error("[checkout] captured Razorpay payment refers to a missing tailoring request", { requestId: payment.orderId, paymentId: paymentEvent.id });
      res.json({ received: true });
      return;
    }
    if (request.status === "CANCELLED") {
      console.error("[checkout] captured Razorpay payment belongs to a cancelled request", { requestId: request.id, paymentId: paymentEvent.id });
      res.json({ received: true });
      return;
    }
    if (request.status === "TAILOR_SELECTED" && request.paymentStatus === "PAID") {
      res.json({ received: true });
      return;
    }
    if (!request.selectedQuoteId || !request.paymentMethod || !["ONLINE", "UPI"].includes(request.paymentMethod)) {
      console.error("[checkout] captured Razorpay payment cannot be reconciled to an online tailoring request", { requestId: request.id, paymentId: paymentEvent.id });
      res.json({ received: true });
      return;
    }

    await finalizeTailoringRequestConfirmation(
      request.id,
      request.selectedQuoteId,
      request.paymentMethod as "ONLINE" | "UPI",
      "PAID",
      {
        deliveryFee: Number(request.deliveryFee ?? 0),
        deliveryMode: request.deliveryMode ?? deliveryModeFromUrgency(request.urgency),
        customerToTailorDistanceMeters: Number(request.customerToTailorDistanceMeters ?? 0),
        totalChargeableDistanceMeters: Number(request.totalChargeableDistanceMeters ?? 0),
        platformFee: Number(request.platformFee ?? 0),
        smallOrderFee: Number(request.smallOrderFee ?? 0),
        homeMeasurementFee: Number(request.homeMeasurementFee ?? 0),
        additionalItems: Array.isArray(request.additionalItems) ? request.additionalItems : [],
        couponCode: request.couponCode ?? undefined,
        discountAmount: Number(request.discountAmount ?? 0),
        totalAmount: Number(request.totalAmount ?? payment.amount)
      }
    );
    res.json({ received: true });
    return;
  }

  if (eventName === "payment.failed" && paymentEvent?.order_id) {
    await PaymentModel.findOneAndUpdate(
      { providerRef: paymentEvent.order_id, method: { $in: ["ONLINE", "UPI"] }, status: "PENDING" },
      { status: "FAILED" },
      { sort: { createdAt: -1 } }
    );
  }

  res.json({ received: true });
}

export async function cancelTailoringRequestController(req: Request, res: Response) {
  const input = cancelTailoringRequestSchema.parse(req.body);
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");

  const updated = await cancelTailoringRequestAndTasks(request.id, input.reason, actorTimelineFields(req));
  res.json({ data: await hydrateTailoringRequest(updated) });
}

export async function updateAdminTailoringCancellationReasonController(req: Request, res: Response) {
  const { reason } = z.object({ reason: z.string().trim().min(1).max(300) }).parse(req.body);
  const updated = await TailoringRequestModel.findOneAndUpdate(
    { _id: String(req.params.id), status: "CANCELLED" },
    { $set: { cancellationReason: reason }, $push: { timelineEvents: { status: "CANCELLED", description: `Cancellation reason updated: ${reason}`, timestamp: new Date(), ...actorTimelineFields(req) } } },
    { returnDocument: "after" }
  );
  if (!updated) throw new AppError(404, "Cancelled tailoring request not found");
  res.json({ data: await hydrateTailoringRequest(updated) });
}

export async function selectTailorQuoteController(req: Request, res: Response) {
  const request = await TailoringRequestModel.findById(String(req.params.id));
  if (!request) throw new AppError(404, "Tailoring request not found");
  if (req.user!.role === "CUSTOMER" && request.customerId !== req.user!.id) throw new AppError(403, "Forbidden");
  if (request.status !== "QUOTE_REQUESTED" && request.status !== "PAYMENT_PENDING") throw new AppError(400, "This request is already closed");

  const quote = await TailorQuoteModel.findOne({ _id: String(req.params.quoteId), requestId: request.id });
  if (!quote) throw new AppError(404, "Quote not found");

  const selectedTailor = await TailorModel.findById(quote.tailorId);
  if (!selectedTailor) throw new AppError(404, "Tailor not found");
  const selectionPoints = await customerAndTailorPoints(request, selectedTailor.toJSON() as Record<string, unknown>);
  const distanceMeters = selectionPoints.customerPoint && selectionPoints.tailorPoint
    ? await roadDistanceMeters(selectionPoints.customerPoint, selectionPoints.tailorPoint)
    : 0;
  const deliveryMode = deliveryModeFromUrgency(request.urgency);
  const deliveryEstimate = customerDeliveryCharge(deliveryMode, distanceMeters);

  await TailorQuoteModel.updateMany({ requestId: request.id, _id: { $ne: quote.id }, status: "RESERVED" }, { status: "SUBMITTED" });
  await TailorQuoteModel.findByIdAndUpdate(quote.id, { status: "RESERVED" });
  const updatedRequest = await TailoringRequestModel.findByIdAndUpdate(
    request.id,
    {
      status: "PAYMENT_PENDING",
      paymentPendingAt: new Date(),
      selectedQuoteId: quote.id,
      paymentStatus: "PENDING",
      orderStatus: "payment_pending",
      deliveryMode,
      deliveryFee: deliveryEstimate.deliveryFee,
      customerToTailorDistanceMeters: deliveryEstimate.oneWayDistanceMeters,
      totalChargeableDistanceMeters: deliveryEstimate.totalChargeableDistanceMeters,
      deliveryFeeLockedAt: new Date(),
      $push: { timelineEvents: { status: "QUOTE_SELECTED", description: `Quote selected from ${selectedTailor.shopName}`, timestamp: new Date(), ...actorTimelineFields(req) } }
    },
    { returnDocument: "after" }
  );
  res.json({ data: { request: await hydrateTailoringRequest(updatedRequest), quote: await hydrateTailorQuote(await TailorQuoteModel.findById(quote.id)) } });
}


















