import { randomUUID } from "node:crypto";
import mongoose, { Schema, type InferSchemaType } from "mongoose";
import { orderStatuses, paymentMethods, paymentStatuses, roles, supportStatuses } from "@darji/shared";
import { attachDarjiIdPlugin, nextDarjiId, type DarjiIdPrefix } from "./utils/darji-id.js";

export async function generateDarjiCustomerId() {
  return nextDarjiId("CUS");
}

export async function generateDarjiPartnerId() {
  return nextDarjiId("DPP");
}

export async function generateDarjiTailorId() {
  return nextDarjiId("TLR");
}

const baseOptions = {
  timestamps: true,
  versionKey: false,
  toJSON: {
    virtuals: true,
    transform: (_doc: unknown, ret: Record<string, unknown>) => {
      ret.id = ret._id;
      delete ret._id;
      return ret;
    }
  }
} as const;

const stringId = {
  type: String,
  default: () => randomUUID()
};

export enum DeliveryType {
  PICKUP = "PICKUP",
  DROP = "DROP"
}

export enum DeliveryRound {
  ONE_PM = "ONE_PM",
  SIX_PM = "SIX_PM"
}

export const deliveryTypes = [DeliveryType.PICKUP, DeliveryType.DROP] as const;
export const deliveryRounds = [DeliveryRound.ONE_PM, DeliveryRound.SIX_PM] as const;


const userSchema = new Schema(
  {
    _id: stringId,
    phone: { type: String, required: true, unique: true, index: true },
    darjiCustomerId: { type: String, unique: true, sparse: true },
    darjiAdminId: { type: String, unique: true, sparse: true },
    name: String,
    customerName: String,
    email: { type: String, sparse: true, unique: true },
    profileUrl: String,
    avatarUrl: String,
    customerAvatarUrl: String,
    gender: String,
    dateOfBirth: String,
    avatarPreset: String,
    avatarUri: String,
    customerAvatarUri: String,
    customerAvatarPreset: String,
    preferredLanguage: { type: String, enum: ["en", "hi"], default: "en" },
    role: { type: String, enum: roles, default: "CUSTOMER", index: true },
    accountStatus: { type: String, enum: ["ACTIVE", "SUSPENDED", "BANNED"], default: "ACTIVE", index: true },
    suspendedUntil: Date,
    moderationReason: String,
    moderatedAt: Date,
    refreshTokenHash: String,
    activeSessionId: { type: String, index: true },
    refreshTokenHashes: { type: Schema.Types.Mixed, default: {} },
    activeSessionIds: { type: Schema.Types.Mixed, default: {} },
    fcmToken: String,
    fcmTokens: [
      {
        token: { type: String, required: true },
        platform: String,
        app: String,
        richRenderer: { type: Boolean, default: false },
        updatedAt: { type: Date, default: Date.now }
      }
    ],
    expoPushTokens: [
      {
        token: { type: String, required: true },
        platform: String,
        app: String,
        richRenderer: { type: Boolean, default: false },
        updatedAt: { type: Date, default: Date.now }
      }
    ],
    notificationPreferences: {
      customer: {
        notifications: { type: Boolean, default: true },
        orderUpdates: { type: Boolean, default: true },
        offersPromotions: { type: Boolean, default: true },
        pickupReminders: { type: Boolean, default: true },
        deliveryUpdates: { type: Boolean, default: true },
        quietHours: { type: Boolean, default: true },
        receivingNotifications: { type: Boolean, default: true }
      }
    },
    devicePermissions: { type: Schema.Types.Mixed, default: {} },
    customerCurrentLocation: {
      type: { type: String, enum: ["Point"] },
      coordinates: { type: [Number] }
    },
    customerLocationAccuracy: Number,
    customerLocationUpdatedAt: Date,
    customerLocationAddressCheckedAt: Date,
    customerLocationAddress: {
      formattedAddress: String,
      area: String,
      city: String,
      state: String,
      postalCode: String
    }
  },
  baseOptions
);
attachDarjiIdPlugin(userSchema, {
  field: "darjiCustomerId",
  prefix: (doc) => String(doc.role ?? "").toUpperCase() === "CUSTOMER" ? "CUS" : undefined
});

const adminAccessSchema = new Schema(
  {
    _id: stringId,
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    name: String,
    role: { type: String, enum: ["ADMIN", "SUPER_ADMIN"], default: "ADMIN", index: true },
    accountStatus: { type: String, enum: ["ACTIVE", "BANNED"], default: "ACTIVE", index: true },
    isOwner: { type: Boolean, default: false, index: true },
    activeSessionId: { type: String, index: true },
    refreshTokenHash: String
  },
  baseOptions
);
adminAccessSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: "string" } } });
adminAccessSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } } });
adminAccessSchema.pre("validate", function ensureAdminIdentifier(this: { phone?: string; email?: string }) {
  if (!this.phone && !this.email) throw new Error("Admin access requires a phone number or email address");
});
attachDarjiIdPlugin(userSchema, {
  field: "darjiAdminId",
  prefix: (doc) => ["ADMIN", "SUPER_ADMIN"].includes(String(doc.role ?? "").toUpperCase()) ? "ADM" : undefined
});


const addressSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    line1: { type: String, required: true },
    line2: String,
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
    landmark: String,
    latitude: Number,
    longitude: Number,
    isDefault: { type: Boolean, default: false }
  },
  baseOptions
);
attachDarjiIdPlugin(addressSchema, { field: "darjiId", prefix: "ADR" });


const serviceCategorySchema = new Schema(
  {
    _id: stringId,
    name: { type: String, required: true, unique: true },
    imageUrl: String
  },
  baseOptions
);
attachDarjiIdPlugin(serviceCategorySchema, { field: "darjiId", prefix: "SGC" });


const serviceSchema = new Schema(
  {
    _id: stringId,
    categoryId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    price: { type: Number, required: true },
    estimatedDelivery: { type: String, required: true },
    description: { type: String, required: true },
    imageUrl: String,
    isActive: { type: Boolean, default: true }
  },
  baseOptions
);
attachDarjiIdPlugin(serviceSchema, { field: "darjiId", prefix: "SRV" });

serviceSchema.index({ categoryId: 1, name: 1 }, { unique: true });

const measurementSchema = new Schema(
  {
    label: String,
    fields: { type: Schema.Types.Mixed, default: {} },
    imageUrl: String
  },
  { _id: false, versionKey: false }
);

const orderItemSchema = new Schema(
  {
    _id: stringId,
    serviceId: { type: String, required: true },
    quantity: { type: Number, default: 1 },
    price: { type: Number, required: true },
    referenceImageUrl: String,
    instructions: String,
    measurement: measurementSchema
  },
  {
    versionKey: false,
    toJSON: {
      virtuals: true,
      transform: (_doc: unknown, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      }
    }
  }
);

const timelineEventSchema = new Schema(
  {
    status: { type: String, required: true },
    description: String,
    timestamp: { type: Date, default: Date.now },
    userId: String,
    userName: String
  },
  { _id: false, versionKey: false }
);

const orderSchema = new Schema(
  {
    _id: stringId,
    orderNumber: { type: String, required: true, unique: true },
    customerId: { type: String, required: true, index: true },
    addressId: { type: String, required: true },
    tailorId: { type: String, index: true },
    pickupPartnerId: { type: String, index: true },
    deliveryPartnerId: { type: String, index: true },
    deliveryType: { type: String, enum: deliveryTypes, index: true },
    deliveryMode: { type: String, enum: ["STANDARD", "EXPRESS", "INSTANT"], index: true },
    customerToTailorDistanceMeters: Number,
    totalChargeableDistanceMeters: Number,
    deliveryFee: Number,
    deliveryFeeLockedAt: Date,
    deliveryRound: { type: String, index: true },
    batchId: { type: String, index: true },
    assignedDeliveryBoyId: { type: String, index: true },
    status: { type: String, enum: orderStatuses, default: "ORDER_PLACED", index: true },
    cancelledAt: Date,
    cancellationReason: String,
    paymentMethod: { type: String, enum: paymentMethods, required: true },
    paymentStatus: { type: String, enum: paymentStatuses, default: "PENDING" },
    subtotal: { type: Number, required: true },
    platformFee: { type: Number, default: 0 },
    smallOrderFee: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    couponCode: String,
    couponBenefitType: String,
    couponDiscountComponent: String,
    totalAmount: { type: Number, required: true },
    pickupScheduledAt: { type: Date, required: true },
    instructions: String,
    pickupImageUrl: String,
    deliveryProofUrl: String,
    finalImageUrl: String,
    items: [orderItemSchema],
    timelineEvents: { type: [timelineEventSchema], default: [] }
  },
  baseOptions
);
attachDarjiIdPlugin(orderSchema, { field: "darjiId", prefix: "ORD" });

const tailorSampleSchema = new Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true },
    bytes: Number,
    format: String,
    originalName: String,
    status: { type: String, enum: ["PENDING", "APPROVED", "REJECTED"], default: "PENDING", index: true },
    uploadedAt: { type: Date, default: Date.now },
    reviewedAt: Date,
    reviewedBy: String,
    rejectionReason: String
  },
  { versionKey: false }
);

const tailorSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, unique: true },
    darjiTailorId: { type: String, unique: true, sparse: true },
    displayName: String,
    shopName: { type: String, required: true },
    specialization: [String],
    rating: { type: Number, default: 0 },
    isAvailable: { type: Boolean, default: true, index: true },
    workingHours: { type: Schema.Types.Mixed },
    settings: { type: Schema.Types.Mixed },
    tailorRoles: { type: [String], enum: ["STITCHING_TAILOR", "MEASUREMENT_PARTNER"], default: ["STITCHING_TAILOR"], index: true },
    measurementPartner: {
      isEnabled: { type: Boolean, default: false, index: true },
      visitPayout: { type: Number, default: 30 },
      serviceAreas: { type: [String], default: [] }
    },
    verificationStatus: { type: String, enum: ["NOT_SUBMITTED", "PENDING", "VERIFIED", "REJECTED", "REUPLOAD_REQUIRED"], default: "NOT_SUBMITTED", index: true },
    verificationSubmittedAt: Date,
    verificationReviewedAt: Date,
    verificationRejectionReason: String,
    verificationReuploadFields: [String],
    verificationRejectedUntil: Date,
    verificationLastRejectedAt: Date,
    verification: { type: Schema.Types.Mixed },
    verificationDraft: { type: Schema.Types.Mixed },
    registrationSnapshot: { type: Schema.Types.Mixed },
    registrationSnapshotCapturedAt: Date,
    sampleGallery: { type: [tailorSampleSchema], default: [] },
    earnings: { type: Number, default: 0 }
  },
  baseOptions
);
attachDarjiIdPlugin(tailorSchema, { field: "darjiTailorId", prefix: "TLR" });


const deliveryPartnerSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, unique: true },
    darjiPartnerId: { type: String, unique: true, sparse: true },
    displayName: String,
    vehicleNumber: String,
    deliveryType: { type: String, enum: deliveryTypes, default: "PICKUP", index: true },
    assignedArea: { type: String, default: "unassigned", index: true },
    isAvailable: { type: Boolean, default: false, index: true },
    rating: { type: Number, default: 0 },
    dailyEarnings: { type: Number, default: 0 },
    weeklyEarnings: { type: Number, default: 0 },
    monthlyEarnings: { type: Number, default: 0 },
    workingHours: { type: Schema.Types.Mixed },
    settings: { type: Schema.Types.Mixed },
    verificationStatus: { type: String, enum: ["NOT_SUBMITTED", "PENDING", "VERIFIED", "REJECTED", "REUPLOAD_REQUIRED"], default: "NOT_SUBMITTED", index: true },
    verificationSubmittedAt: Date,
    verificationReviewedAt: Date,
    verificationRejectionReason: String,
    verification: { type: Schema.Types.Mixed },
    verificationDraft: { type: Schema.Types.Mixed },
    registrationSnapshot: { type: Schema.Types.Mixed },
    registrationSnapshotCapturedAt: Date,
    // Live location tracking (optional, backward-compatible)
    currentLocation: {
      type: new Schema(
        {
          type: { type: String, enum: ["Point"], required: true },
          coordinates: {
            type: [Number],
            required: true,
            validate: {
              validator: (coordinates: number[]) => coordinates.length === 2
                && coordinates.every((coordinate) => Number.isFinite(coordinate)),
              message: "A delivery location must contain valid longitude and latitude coordinates"
            }
          }
        },
        { _id: false }
      ),
      default: undefined
    },
    lastLocationAccuracy: { type: Number },
    lastLocationUpdatedAt: { type: Date },
    lastLocationHeading: { type: Number },
    lastLocationSpeed: { type: Number }
  },
  baseOptions
);
attachDarjiIdPlugin(deliveryPartnerSchema, {
  field: "darjiPartnerId",
  prefix: (doc) => String(doc.deliveryType ?? "").toUpperCase() === "DROP" ? "DDP" : "DPP"
});
deliveryPartnerSchema.index({ currentLocation: "2dsphere" }, { sparse: true });


const paymentSchema = new Schema(
  {
    _id: stringId,
    orderId: { type: String, required: true, index: true },
    method: { type: String, enum: paymentMethods, required: true },
    status: { type: String, enum: paymentStatuses, default: "PENDING", index: true },
    amount: { type: Number, required: true },
    providerRef: String,
    cashCorrectedAt: Date,
    paidAt: Date,
    refundedAt: Date
  },
  baseOptions
);
attachDarjiIdPlugin(paymentSchema, { field: "darjiId", prefix: "PAY" });


const couponSchema = new Schema(
  {
    _id: stringId,
    code: { type: String, required: true, unique: true },
    description: { type: String, required: true },
    benefitType: { type: String, enum: ["ORDER_FLAT", "ORDER_PERCENTAGE", "FREE_DELIVERY", "DELIVERY_PERCENTAGE", "WAIVE_PLATFORM_FEE", "WAIVE_SMALL_ORDER_FEE", "FREE_MEASUREMENT"] },
    discountType: { type: String, enum: ["FLAT", "PERCENTAGE"], required: true },
    discountValue: { type: Number, required: true },
    minOrderValue: { type: Number, default: 0 },
    maxDiscount: Number,
    usageLimit: Number,
    perCustomerLimit: Number,
    maxCampaignDiscount: Number,
    totalDiscountIssued: { type: Number, default: 0, min: 0 },
    usedCount: { type: Number, default: 0, min: 0 },
    startsAt: Date,
    expiresAt: Date,
    orderEligibilityType: { type: String, enum: ["ANY", "FIRST", "EXACT", "RANGE"], default: "ANY" },
    orderNumber: Number,
    orderNumberFrom: Number,
    orderNumberTo: Number,
    audienceType: { type: String, enum: ["EVERYONE", "SELECTED_CUSTOMERS", "NEW_CUSTOMERS", "INACTIVE_CUSTOMERS", "REGISTERED_BETWEEN"], default: "EVERYONE" },
    selectedCustomerIds: { type: [String], default: [] },
    inactiveDays: Number,
    registeredAfter: Date,
    registeredBefore: Date,
    orderScope: { type: String, enum: ["BOTH", "CATALOG", "TAILORING"], default: "BOTH" },
    allowedDeliveryModes: { type: [String], enum: ["STANDARD", "EXPRESS", "INSTANT"], default: [] },
    allowedPaymentMethods: { type: [String], enum: paymentMethods, default: [] },
    isActive: { type: Boolean, default: true }
  },
  baseOptions
);
attachDarjiIdPlugin(couponSchema, { field: "darjiId", prefix: "CPN" });

const couponRedemptionSchema = new Schema(
  {
    _id: stringId,
    couponId: { type: String, required: true, index: true },
    customerId: { type: String, required: true, index: true },
    count: { type: Number, default: 0, min: 0 },
    orderIds: { type: [String], default: [] },
    redemptions: { type: [new Schema({ orderId: { type: String, required: true }, orderType: { type: String, enum: ["CATALOG", "TAILORING"], required: true }, discountAmount: { type: Number, required: true }, benefitType: String, affectedComponent: String, redeemedAt: { type: Date, default: Date.now } }, { _id: false })], default: [] }
  },
  baseOptions
);
couponRedemptionSchema.index({ couponId: 1, customerId: 1 }, { unique: true });


const notificationSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    orderId: String,
    title: { type: String, required: true },
    body: { type: String, required: true },
    readAt: Date
  },
  baseOptions
);
attachDarjiIdPlugin(notificationSchema, { field: "darjiId", prefix: "NTF" });

const operationalAlertSchema = new Schema(
  {
    _id: stringId,
    type: { type: String, required: true, index: true },
    status: { type: String, enum: ["OPEN", "ACKNOWLEDGED", "RESOLVED"], default: "OPEN", index: true },
    severity: { type: String, enum: ["INFO", "WARNING", "CRITICAL"], default: "WARNING", index: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    dedupeKey: { type: String, required: true, unique: true },
    entityType: String,
    entityId: String,
    customerId: String,
    customerName: String,
    customerPhone: String,
    metadata: { type: Schema.Types.Mixed, default: {} },
    acknowledgedAt: Date,
    acknowledgedBy: String,
    resolvedAt: Date,
    resolvedBy: String,
    emailSentAt: Date,
    emailError: String
  },
  baseOptions
);
attachDarjiIdPlugin(operationalAlertSchema, { field: "darjiId", prefix: "ALT" });

const operationalAlertEmailDispatchSchema = new Schema(
  {
    dedupeKey: { type: String, required: true, unique: true, index: true },
    incidentKey: { type: String, required: true, index: true },
    recipient: { type: String, required: true, index: true },
    category: { type: String, required: true },
    title: { type: String, required: true },
    status: { type: String, enum: ["PENDING", "SENT", "ERROR"], default: "PENDING", index: true },
    attemptedAt: Date,
    sentAt: Date,
    leaseToken: String,
    leaseUntil: Date,
    lastError: String
  },
  baseOptions
);

const measurementVisitMediaSchema = new Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true },
    resourceType: { type: String, enum: ["image", "video", "audio"], required: true },
    bytes: { type: Number, required: true },
    format: String,
    originalName: String
  },
  { _id: false, versionKey: false }
);

const itemMeasurementSubmissionSchema = new Schema(
  {
    itemId: String,
    label: String,
    fields: { type: Schema.Types.Mixed, default: {} },
    notes: String
  },
  { _id: false, versionKey: false }
);

const measurementVisitSchema = new Schema(
  {
    _id: stringId,
    darjiId: { type: String, unique: true, sparse: true },
    requestId: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    stitchingTailorId: { type: String, required: true, index: true },
    offeredTailorId: { type: String, index: true },
    assignedTailorId: { type: String, index: true },
    declinedTailorIds: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["OFFERED_TO_STITCHING_TAILOR", "POOL", "ACCEPTED", "IN_PROGRESS", "SUBMITTED", "CANCELLED", "EXPIRED"],
      default: "OFFERED_TO_STITCHING_TAILOR",
      index: true
    },
    scheduledAt: { type: Date, required: true, index: true },
    preferredMeasurementSlot: String,
    visitPayout: { type: Number, default: 30 },
    measurementDistanceMeters: Number,
    customerName: String,
    customerPhone: String,
    pickupAddress: String,
    pickupLocation: { type: Schema.Types.Mixed },
    garmentSummary: String,
    offerExpiresAt: { type: Date, index: true },
    poolOpenedAt: Date,
    acceptedAt: Date,
    submittedAt: Date,
    cancelledAt: Date,
    otpVerifiedAt: Date,
    submission: {
      measurement: measurementSchema,
      itemMeasurements: { type: [itemMeasurementSubmissionSchema], default: [] },
      fitPreferences: { type: [String], default: [] },
      notes: String,
      specialInstructions: String,
      voiceNotes: { type: [measurementVisitMediaSchema], default: [] },
      photos: { type: [measurementVisitMediaSchema], default: [] }
    }
  },
  baseOptions
);
attachDarjiIdPlugin(measurementVisitSchema, { field: "darjiId", prefix: "MVS" });


const reviewSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    orderId: { type: String, required: true, index: true },
    kind: { type: String, enum: ["tailor", "delivery", "app"], default: "tailor", index: true },
    rating: { type: Number, min: 1, max: 5, required: true },
    comment: String,
    isFeatured: { type: Boolean, default: false },
    isHidden: { type: Boolean, default: false }
  },
  baseOptions
);
attachDarjiIdPlugin(reviewSchema, { field: "darjiId", prefix: "RVW" });


const walletSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    userType: { type: String, enum: ["TAILOR", "DELIVERY_PARTNER", "ADMIN"], default: "TAILOR", index: true },
    balance: { type: Number, default: 0 }
  },
  baseOptions
);
attachDarjiIdPlugin(walletSchema, { field: "darjiId", prefix: "WLT" });
walletSchema.index({ userId: 1, userType: 1 }, { unique: true });


const walletTransactionSchema = new Schema(
  {
    _id: stringId,
    walletId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    userType: { type: String, enum: ["TAILOR", "DELIVERY_PARTNER"], required: true, index: true },
    orderId: { type: String, index: true },
    transactionType: { type: String, enum: ["CREDIT", "DEBIT"], required: true, index: true },
    category: { type: String, enum: ["ORDER_EARNING", "WEEKLY_PAYOUT", "BONUS", "PENALTY", "ADJUSTMENT"], required: true, index: true },
    amount: { type: Number, required: true },
    balanceAfterTransaction: { type: Number, required: true },
    remarks: String,
    receiptUrl: String,
    referenceNumber: String,
    weekStart: Date,
    weekEnd: Date,
    createdBy: String
  },
  baseOptions
);
attachDarjiIdPlugin(walletTransactionSchema, { field: "darjiId", prefix: "WTX" });

walletTransactionSchema.index(
  { userId: 1, userType: 1, orderId: 1, category: 1, transactionType: 1 },
  { unique: true, partialFilterExpression: { orderId: { $exists: true }, category: "ORDER_EARNING", transactionType: "CREDIT" } }
);

const paymentHistorySchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    userType: { type: String, enum: ["TAILOR", "DELIVERY_PARTNER"], required: true, index: true },
    walletTransactionId: { type: String, required: true, index: true },
    amount: { type: Number, required: true },
    receiptUrl: { type: String, required: true },
    notes: String,
    paidBy: { type: String, required: true },
    weekStart: Date,
    weekEnd: Date,
    referenceNumber: String,
    allocations: {
      type: [
        new Schema(
          {
            earningTransactionId: { type: String, required: true, index: true },
            sourceId: { type: String, index: true },
            sourceType: {
              type: String,
              enum: ["STITCHING", "MEASUREMENT", "DELIVERY_TASK", "DELIVERY_BATCH", "BONUS", "ADJUSTMENT"],
              required: true
            },
            amount: { type: Number, required: true },
            originalAmount: { type: Number, required: true },
            label: { type: String, required: true },
            earnedAt: Date
          },
          { _id: false }
        )
      ],
      default: []
    },
    allocationMode: { type: String, enum: ["EXACT", "RECONSTRUCTED"], default: "EXACT" },
    status: { type: String, enum: ["PAID", "VOID"], default: "PAID", index: true },
    paidAt: { type: Date, default: Date.now }
  },
  baseOptions
);
paymentHistorySchema.index({ "allocations.sourceId": 1, userType: 1 });

const transactionSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    entityType: { type: String, enum: ["CUSTOMER", "TAILOR", "DELIVERY_PARTNER", "ADMIN"], required: true, default: "CUSTOMER" },
    type: { type: String, enum: ["CREDIT", "DEBIT"], required: true },
    category: { type: String, enum: ["PAYMENT", "COD", "PAYOUT", "FEE", "REFUND", "OTHER"], required: true, default: "PAYMENT" },
    amount: { type: Number, required: true },
    orderId: { type: String, index: true },
    note: String
  },
  baseOptions
);
attachDarjiIdPlugin(transactionSchema, { field: "darjiId", prefix: "TXN" });


const otpRequestSchema = new Schema(
  {
    _id: stringId,
    phone: { type: String, required: true, index: true },
    userId: String,
    role: String,
    platform: String,
    providerSessionId: String,
    expiresAt: { type: Date, required: true },
    provider: { type: String, enum: ["twofactor"], default: "twofactor", index: true },
    consumedAt: Date,
    attempts: { type: Number, default: 0 }
  },
  baseOptions
);
otpRequestSchema.index({ phone: 1, createdAt: -1 });
otpRequestSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const otpCooldownSchema = new Schema({
  _id: { type: String, required: true },
  nextAllowedAt: { type: Date, required: true },
  reservationId: { type: String, required: true }
});

const otpMetricSchema = new Schema(
  {
    _id: { type: String, required: true },
    successfulSendCount: { type: Number, default: 0, min: 0 },
    lastSentAt: Date
  },
  { timestamps: true, versionKey: false }
);

// Delivery history outlives the short-lived authentication session. No OTP code
// is stored here. The provider session ID also deduplicates delivery callbacks.
const otpDeliverySchema = new Schema({
  _id: { type: String, required: true },
  phone: { type: String, required: true, index: true },
  role: String,
  providerSessionId: { type: String, index: true },
  status: { type: String, enum: ["PENDING", "DELIVERED", "FAILED", "REJECTED", "REQUEST_FAILED"], required: true },
  requestedAt: { type: Date, required: true, index: true },
  acceptedAt: Date,
  reportedAt: Date,
  failureReason: String
}, { timestamps: true, versionKey: false });

const supportMessageSchema = new Schema(
  {
    sender: { type: String, enum: ["client", "admin", "system", "internal"], required: true },
    senderId: String,
    senderName: String,
    text: { type: String, required: true },
    attachments: [String],
    attachmentUrl: String,
    attachmentName: String,
    attachmentSize: Number,
    thumbnail: String,
    read: { type: Boolean, default: false },
    type: { type: String, enum: ["text", "voice", "audio", "image", "video", "document", "system"], default: "text" },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false, versionKey: false }
);

const supportTicketSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    userRole: { type: String, enum: roles, required: true, index: true },
    orderId: String,
    subject: { type: String, required: true },
    message: { type: String, required: true },
    status: { type: String, enum: supportStatuses, default: "OPEN", index: true },
    adminResponse: String,
    category: String,
    priority: { type: String, enum: ["LOW", "MEDIUM", "HIGH", "URGENT"], default: "MEDIUM", index: true },
    assignedTo: { type: String, index: true },
    attachments: [String],
    messages: { type: [supportMessageSchema], default: [] }
  },
  baseOptions
);
attachDarjiIdPlugin(supportTicketSchema, { field: "darjiId", prefix: "TKT" });
supportTicketSchema.index({ userId: 1, userRole: 1, createdAt: -1 });
supportTicketSchema.index({ userRole: 1, status: 1, createdAt: -1 });


const bugReportSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    userRole: { type: String, enum: roles, required: true, index: true },
    title: { type: String, required: true },
    description: { type: String, required: true },
    screenshot: String,
    deviceInfo: { type: String, required: true },
    appVersion: { type: String, default: "0.1.0" },
    status: { type: String, enum: ["NEW", "INVESTIGATING", "IN_PROGRESS", "FIXED", "CLOSED"], default: "NEW", index: true },
    assignedTo: { type: String, index: true },
    messages: { type: [supportMessageSchema], default: [] }
  },
  baseOptions
);
attachDarjiIdPlugin(bugReportSchema, { field: "darjiId", prefix: "BUG" });
bugReportSchema.index({ userId: 1, userRole: 1, createdAt: -1 });
bugReportSchema.index({ userRole: 1, status: 1, createdAt: -1 });


const accountChangeRequestSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    userRole: { type: String, enum: ["CUSTOMER", "TAILOR", "DELIVERY_PARTNER"], required: true, index: true },
    type: { type: String, required: true, index: true },
    requestedValues: { type: Schema.Types.Mixed, required: true },
    documents: [String],
    status: { type: String, enum: ["PENDING", "APPROVED", "REJECTED"], default: "PENDING", index: true },
    adminNotes: String,
    processedBy: String,
    processedByName: String,
    processedAt: Date,
    messages: { type: [supportMessageSchema], default: [] }
  },
  baseOptions
);
attachDarjiIdPlugin(accountChangeRequestSchema, { field: "darjiId", prefix: "CRQ" });


const requestMediaSchema = new Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true },
    resourceType: { type: String, enum: ["image", "video", "audio"], required: true },
    bytes: { type: Number, required: true },
    format: String,
    originalName: String
  },
  { _id: false, versionKey: false }
);

const tailoringRequestItemSchema = new Schema(
  {
    _id: stringId,
    description: { type: String, default: "" },
    gender: String,
    clothType: { type: String, required: true },
    workType: { type: String, required: true },
    serviceCategory: String,
    selectedWorkItems: { type: [String], default: [] },
    otherWorkDescription: String,
    measurement: measurementSchema,
    measurementNotes: String,
    media: [requestMediaSchema],
    voiceNotes: [requestMediaSchema],
    sampleProvided: { type: Boolean, default: false },
    sampleMedia: [requestMediaSchema],
    designMedia: [requestMediaSchema],
    homeMeasurementBooked: { type: Boolean, default: false },
    preferredMeasurementSlot: String
  },
  {
    versionKey: false,
    toJSON: {
      virtuals: true,
      transform: (_doc: unknown, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      }
    }
  }
);

const tailoringRequestSchema = new Schema(
  {
    _id: stringId,
    customerId: { type: String, required: true, index: true },
    description: { type: String, default: "" },
    gender: String,
    clothType: { type: String, required: true },
    workType: { type: String, required: true },
    serviceCategory: String,
    selectedWorkItems: { type: [String], default: [] },
    otherWorkDescription: String,
    urgency: { type: String, required: true },
    measurement: measurementSchema,
    measurementNotes: String,
    pickupAddress: { type: String, required: true },
    pickupLocation: { type: Schema.Types.Mixed },
    media: [requestMediaSchema],
    voiceNotes: [requestMediaSchema],
    sampleProvided: { type: Boolean, default: false },
    sampleMedia: [requestMediaSchema],
    designMedia: [requestMediaSchema],
    homeMeasurementBooked: { type: Boolean, default: false },
    items: { type: [tailoringRequestItemSchema], default: [] },
    receivedMedia: [requestMediaSchema],
    stitchedMedia: [requestMediaSchema],
    selectedQuoteId: { type: String, index: true },
    paymentMethod: { type: String, enum: paymentMethods },
    paymentStatus: { type: String, enum: paymentStatuses, default: "PENDING", index: true },
    paymentPendingAt: { type: Date, index: true },
    lastQuoteSentAt: { type: Date, index: true },
    quoteAmount: Number,
    deliveryFee: Number,
    deliveryMode: { type: String, enum: ["STANDARD", "EXPRESS", "INSTANT"], index: true },
    customerToTailorDistanceMeters: Number,
    totalChargeableDistanceMeters: Number,
    deliveryFeeLockedAt: Date,
    platformFee: Number,
    smallOrderFee: { type: Number, default: 0 },
    homeMeasurementFee: Number,
    allowTailoringWithoutMeasurementVisit: { type: Boolean, default: false },
    measurementBypassAllowedAt: Date,
    measurementBypassAllowedBy: String,
    measurementBypassReason: String,
    couponCode: String,
    discountAmount: { type: Number, default: 0 },
    couponBenefitType: String,
    couponDiscountComponent: String,
    itemCount: { type: Number, default: 1 },
    additionalItems: { type: [Schema.Types.Mixed], default: [] },
    totalAmount: Number,
    deliveryType: { type: String, enum: deliveryTypes, index: true },
    deliveryRound: { type: String, index: true },
    batchId: { type: String, index: true },
    assignedDeliveryBoyId: { type: String, index: true },
    assignedTailorId: { type: String, index: true },
    pickupPartnerId: { type: String, index: true },
    deliveryPartnerId: { type: String, index: true },
    confirmedAt: Date,
    cancelledAt: Date,
    cancellationFee: Number,
    cancellationReason: String,
    orderStatus: {
      type: String,
      enum: ["payment_pending", "tailor_accepted", "pickup_started", "picked_up_from_customer", "received_by_tailor", "ready_for_delivery", "out_for_delivery", "delivery_retry_scheduled", "delivery_issue", "completed", "cancelled"],
      index: true
    },
    workStatus: { type: String, enum: ["ACCEPTED", "WORKING", "READY"], default: "ACCEPTED", index: true },
    status: { type: String, enum: ["QUOTE_REQUESTED", "PAYMENT_PENDING", "TAILOR_SELECTED", "CANCELLED"], default: "QUOTE_REQUESTED", index: true },
    manualCompletionAt: Date,
    manualCompletionBy: String,
    manualCompletionNote: String,
    timelineEvents: { type: [timelineEventSchema], default: [] },
    preferredMeasurementSlot: String
  },
  baseOptions
);
attachDarjiIdPlugin(tailoringRequestSchema, { field: "darjiId", prefix: "TRQ" });


const tailorQuoteSchema = new Schema(
  {
    _id: stringId,
    requestId: { type: String, required: true, index: true },
    tailorId: { type: String, required: true, index: true },
    price: { type: Number, required: true },
    serviceLevel: { type: String, enum: ["STANDARD", "EXPRESS", "INSTANT"], index: true },
    estimatedDays: { type: Number, required: true },
    estimatedHours: Number,
    message: String,
    pickupIncluded: { type: Boolean, default: true },
    status: { type: String, enum: ["SUBMITTED", "RESERVED", "ACCEPTED", "REJECTED", "EXPIRED"], default: "SUBMITTED", index: true }
  },
  baseOptions
);
attachDarjiIdPlugin(tailorQuoteSchema, { field: "darjiId", prefix: "QUO" });

tailorQuoteSchema.index({ requestId: 1, tailorId: 1 }, { unique: true });

const deliveryRequestSchema = new Schema(
  {
    _id: stringId,
    taskId: { ...stringId, unique: true, index: true },
    orderId: { type: String, required: true, index: true },
    tailorId: { type: String, index: true },
    customerId: { type: String, required: true, index: true },
    type: { type: String, enum: ["customer_to_tailor", "tailor_to_customer", "darji_to_customer"], required: true, index: true },
    deliveryType: { type: String, enum: deliveryTypes, required: true, index: true },
    serviceLevel: { type: String, enum: ["STANDARD", "EXPRESS", "INSTANT"], default: "STANDARD", index: true },
    deliveryRound: { type: String, required: true, index: true },
    roundAt: { type: Date, required: true, index: true },
    assignedArea: { type: String, default: "unassigned", index: true },
    batchId: { type: String, index: true },
    assignedDeliveryPartnerId: { type: String, index: true },
    assignedDeliveryBoyId: { type: String, index: true },
    taskStatus: { type: String, enum: ["pending", "accepted", "picked_up", "delivered", "cancelled"], default: "pending", index: true },
    shift: { type: String, enum: ["morning", "evening"], required: true, index: true },
    estimatedDistanceKm: Number,
    distanceMeters: Number,
    estimatedEarnings: { type: Number, required: true },
    estimatedPayout: Number,
    finalPayout: Number,
    pickupAddress: { type: String, required: true },
    dropAddress: { type: String, required: true },
    pickupLocation: { type: Schema.Types.Mixed },
    dropLocation: { type: Schema.Types.Mixed },
    customerName: String,
    customerPhone: String,
    tailorName: String,
    tailorPhone: String,
    clothType: String,
    workType: String,
    itemCount: { type: Number, default: 1 },
    paymentMethod: { type: String, enum: paymentMethods },
    paymentStatus: { type: String, enum: paymentStatuses, default: "PENDING" },
    totalAmount: Number,
    cashCollectionRequired: { type: Boolean, default: false },
    cashCollected: { type: Boolean, default: false },
    cashCollectedAt: Date,
    sampleProvided: { type: Boolean, default: false },
    sampleMedia: [requestMediaSchema],
    partnerLocation: { type: Schema.Types.Mixed },
    lastLocationAt: Date,
    deadlineAt: Date,
    retryStatus: { type: String, enum: ["ACTIVE", "PENDING_RETRY", "ACTION_REQUIRED", "CANCELLED", "RESOLVED"], default: "ACTIVE", index: true },
    retryCount: { type: Number, default: 0, index: true },
    lastFailureReason: String,
    lastFailureAt: Date,
    nextScheduledBatch: { type: Date, index: true },
    nextDeliveryRound: String,
    routePosition: Number,
    routeTotal: Number,
    etaWindowStart: Date,
    etaWindowEnd: Date,
    failureHistory: {
      type: [{
        reason: String,
        note: String,
        failedAt: Date,
        action: String,
        nextScheduledBatch: Date,
        deliveryRound: String,
        actorId: String
      }],
      default: []
    },
    acceptedAt: Date,
    pickedUpAt: Date,
    deliveredAt: Date,
    pickupOtpOverride: String,
    dropOtpOverride: String,
    pickupOtpVerifiedAt: Date,
    dropOtpVerifiedAt: Date,
    notificationSentAt: Date,
    clothPhotos: [requestMediaSchema],
    samplePhotos: [requestMediaSchema],
    deliveryPhotos: [requestMediaSchema],
    manualCompletionAt: Date,
    manualCompletionBy: String,
    manualCompletionNote: String,
    timelineEvents: { type: [timelineEventSchema], default: [] }
  },
  baseOptions
);
attachDarjiIdPlugin(deliveryRequestSchema, { field: "darjiId", prefix: "DRQ" });

deliveryRequestSchema.index({ orderId: 1, type: 1 }, { unique: true });

const deliveryBatchSchema = new Schema(
  {
    _id: stringId,
    batchId: { ...stringId, unique: true, index: true },
    deliveryPartnerId: { type: String, index: true },
    deliveryType: { type: String, enum: deliveryTypes, required: true, index: true },
    serviceLevel: { type: String, enum: ["STANDARD", "EXPRESS"], default: "STANDARD", index: true },
    deliveryJobIds: [{ type: String }],
    riderStartLocation: { type: Schema.Types.Mixed },
    optimizedStops: { type: [Schema.Types.Mixed], default: [] },
    optimizationTotalDistanceMeters: Number,
    payableOptimizedDistanceMeters: Number,
    estimatedDurationSeconds: Number,
    estimatedPayout: Number,
    finalPayout: Number,
    deliveryRound: { type: String, required: true, index: true },
    roundAt: { type: Date, required: true, index: true },
    lockAt: { type: Date, required: true, index: true },
    lockedAt: Date,
    routeOptimizedAt: Date,
    shift: { type: String, enum: ["morning", "evening"], required: true, index: true },
    area: { type: String, required: true, default: "unassigned", index: true },
    slotIndex: { type: Number, default: 1, index: true },
    tasks: [{ type: String, required: true }],
    ordersCount: { type: Number, default: 0 },
    pickupCount: { type: Number, default: 0 },
    dropCount: { type: Number, default: 0 },
    estimatedEarnings: { type: Number, default: 0 },
    totalDistance: { type: Number, default: 0 },
    status: { type: String, enum: ["scheduled", "locked", "active", "completed", "cancelled"], default: "scheduled", index: true }
  },
  baseOptions
);
attachDarjiIdPlugin(deliveryBatchSchema, { field: "darjiId", prefix: "DBT" });

deliveryBatchSchema.index({ deliveryRound: 1, roundAt: 1, slotIndex: 1 }, { unique: true });

const settingSchema = new Schema(
  {
    _id: stringId,
    key: { type: String, required: true, unique: true },
    value: { type: Schema.Types.Mixed, required: true }
  },
  baseOptions
);

const promotionalBannerSchema = new Schema(
  {
    _id: stringId,
    title: { type: String, required: true, trim: true, maxlength: 120 },
    imageUrl: { type: String, required: true, trim: true },
    imagePublicId: { type: String, default: "" },
    altText: { type: String, required: true, trim: true, maxlength: 240 },
    active: { type: Boolean, default: false, index: true },
    priority: { type: Number, required: true, min: 1, default: 1, index: true },
    category: { type: String, enum: ["GENERAL", "FESTIVAL", "OFFER", "ANNOUNCEMENT"], default: "GENERAL", index: true },
    actionType: { type: String, enum: ["NONE", "SCREEN", "COUPONS", "TAILORING_REQUEST", "EXTERNAL_URL", "CONTACT"], default: "NONE" },
    actionDestination: { type: String, default: "" },
    startsAt: { type: Date, default: null, index: true },
    expiresAt: { type: Date, default: null, index: true },
    requiredFestivalMode: { type: String, default: "", index: true },
    createdBy: { type: String, default: "" },
    updatedBy: { type: String, default: "" }
  },
  baseOptions
);
promotionalBannerSchema.index({ active:  1, priority: 1, startsAt: 1, expiresAt: 1 });

const marketingSignupSchema = new Schema(
  {
    _id: stringId,
    source: { type: String, enum: ["launch_notify", "footer_newsletter"], required: true, index: true },
    email: { type: String, trim: true, lowercase: true },
    clientId: { type: String, trim: true }
  },
  baseOptions
);
marketingSignupSchema.index(
  { source: 1, email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: "string" } } }
);

const serviceAreaInterestSchema = new Schema(
  {
    _id: stringId,
    userId: { type: String, required: true, index: true },
    customerName: { type: String, trim: true },
    customerPhone: { type: String, trim: true, index: true },
    address: { type: String, required: true, trim: true },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    status: { type: String, enum: ["requested", "notified"], default: "requested", index: true }
  },
  baseOptions
);
serviceAreaInterestSchema.index({ userId: 1, latitude: 1, longitude: 1 }, { unique: true });
marketingSignupSchema.index(
  { source: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: "string" } } }
);

const adminOrderNoteSchema = new Schema(
  {
    adminId: { type: String, required: true },
    adminName: { type: String, required: true },
    note: { type: String, required: true, maxlength: 2000 },
    createdAt: { type: Date, default: Date.now }
  },
  { _id: true, versionKey: false }
);

const adminOrderMetadataSchema = new Schema(
  {
    _id: stringId,
    entityId: { type: String, required: true, unique: true, index: true },
    priority: { type: String, enum: ["Normal", "High", "Urgent", "VIP"], default: "Normal", index: true },
    notes: { type: [adminOrderNoteSchema], default: [] },
    updatedBy: String
  },
  baseOptions
);

const realizedFinanceAdjustmentSchema = new Schema(
  {
    _id: stringId,
    orderId: { type: String, required: true, unique: true, index: true },
    collectedAmount: { type: Number, required: true, min: 0 },
    stitchingCost: { type: Number, required: true, min: 0 },
    measurementCost: { type: Number, required: true, min: 0 },
    deliveryCost: { type: Number, required: true, min: 0 },
    packagingCost: { type: Number, required: true, min: 0 },
    updatedBy: { type: String, required: true }
  },
  baseOptions
);

const adminAuditLogSchema = new Schema(
  {
    _id: stringId,
    actorId: { type: String, required: true, index: true },
    actorRole: { type: String, required: true, index: true },
    actorName: String,
    actorPhone: String,
    category: { type: String, default: "OTHER", index: true },
    action: String,
    ipAddress: String,
    userAgent: String,
    method: { type: String, required: true },
    path: { type: String, required: true, index: true },
    statusCode: { type: Number, required: true },
    entityType: { type: String, index: true },
    entityId: { type: String, index: true },
    summary: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} }
  },
  baseOptions
);
adminAuditLogSchema.index({ createdAt: -1 });

const notificationCampaignSchema = new Schema(
  {
    _id: stringId,
    channel: { type: String, enum: ["push"], default: "push" },
    target: { type: String, enum: ["everyone", "customers", "tailors", "delivery", "customer", "tailor", "delivery_partner"], required: true },
    targetUserId: { type: String, index: true },
    title: { type: String, required: true, maxlength: 120 },
    body: { type: String, required: true, maxlength: 500 },
    // Optional, versioned composer data. Keeping the plain title/body fields means
    // older clients and all automatic notifications continue to work unchanged.
    payloadVersion: { type: Number, default: 1 },
    category: { type: String, default: "GENERAL_ANNOUNCEMENT" },
    bodyFormat: { type: String, enum: ["PLAIN_TEXT", "RESTRICTED_RICH_TEXT"], default: "PLAIN_TEXT" },
    richBody: { type: Schema.Types.Mixed },
    style: { type: String, enum: ["STANDARD", "BIG_TEXT", "LARGE_ICON", "BIG_PICTURE", "ACTION"], default: "STANDARD" },
    largeIconUrl: String,
    imageUrl: String,
    action: { type: Schema.Types.Mixed },
    isTest: { type: Boolean, default: false },
    status: { type: String, enum: ["SCHEDULED", "SENDING", "SENT", "FAILED"], required: true, index: true },
    scheduledAt: { type: Date, index: true },
    sentAt: Date,
    recipientCount: { type: Number, default: 0 },
    eligibleRecipientCount: { type: Number, default: 0 },
    deviceCount: { type: Number, default: 0 },
    deliveredCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    error: String,
    createdBy: { type: String, required: true, index: true }
  },
  baseOptions
);

const translationCacheSchema = new Schema(
  {
    translationKey: { type: String, required: true, unique: true, index: true },
    sourceLanguage: { type: String, enum: ["en", "hi"], required: true, index: true },
    targetLanguage: { type: String, enum: ["en", "hi"], required: true, index: true },
    sourceText: { type: String, required: true },
    normalizedText: { type: String, required: true },
    translatedText: { type: String, required: true },
    context: { type: String, default: "general", index: true },
    usageCount: { type: Number, default: 1 },
    lastUsedAt: { type: Date, default: Date.now }
  },
  baseOptions
);

translationCacheSchema.index({ sourceLanguage: 1, targetLanguage: 1, normalizedText: 1, context: 1 }, { unique: true });
notificationCampaignSchema.index({ status: 1, scheduledAt: 1 });

export const UserModel = mongoose.model("User", userSchema);
export const AdminAccessModel = mongoose.model("AdminAccess", adminAccessSchema, "admin_access");
export const AddressModel = mongoose.model("Address", addressSchema);
export const ServiceCategoryModel = mongoose.model("ServiceCategory", serviceCategorySchema);
export const ServiceModel = mongoose.model("Service", serviceSchema);
export const OrderModel = mongoose.model("Order", orderSchema);
export const TailorModel = mongoose.model("Tailor", tailorSchema);
export const DeliveryPartnerModel = mongoose.model("DeliveryPartner", deliveryPartnerSchema);
export const PaymentModel = mongoose.model("Payment", paymentSchema);
export const CouponModel = mongoose.model("Coupon", couponSchema);
export const CouponRedemptionModel = mongoose.model("CouponRedemption", couponRedemptionSchema, "coupon_redemptions");
export const NotificationModel = mongoose.model("Notification", notificationSchema);
export const OperationalAlertModel = mongoose.model("OperationalAlert", operationalAlertSchema, "operational_alerts");
export const OperationalAlertEmailDispatchModel = mongoose.model("OperationalAlertEmailDispatch", operationalAlertEmailDispatchSchema, "operational_alert_email_dispatches");
export const MeasurementVisitModel = mongoose.model("MeasurementVisit", measurementVisitSchema, "measurement_visits");
export const ReviewModel = mongoose.model("Review", reviewSchema);
export const WalletModel = mongoose.model("Wallet", walletSchema);
export const WalletTransactionModel = mongoose.model("WalletTransaction", walletTransactionSchema);
export const PaymentHistoryModel = mongoose.model("PaymentHistory", paymentHistorySchema);
export const TransactionModel = mongoose.model("Transaction", transactionSchema);
export const OtpRequestModel = mongoose.model("OtpRequest", otpRequestSchema);
export const OtpCooldownModel = mongoose.model("OtpCooldown", otpCooldownSchema);
export const OtpMetricModel = mongoose.model("OtpMetric", otpMetricSchema, "otp_metrics");
export const OtpDeliveryModel = mongoose.model("OtpDelivery", otpDeliverySchema, "otp_deliveries");
export const SupportTicketModel = mongoose.model("SupportTicket", supportTicketSchema);
export const BugReportModel = mongoose.model("BugReport", bugReportSchema);
export const AccountChangeRequestModel = mongoose.model("AccountChangeRequest", accountChangeRequestSchema);
export const TailoringRequestModel = mongoose.model("TailoringRequest", tailoringRequestSchema);
export const TailorQuoteModel = mongoose.model("TailorQuote", tailorQuoteSchema);
export const DeliveryRequestModel = mongoose.model("DeliveryTask", deliveryRequestSchema, "delivery_tasks");
export const DeliveryBatchModel = mongoose.model("DeliveryBatch", deliveryBatchSchema, "delivery_batches");
export const SettingModel = mongoose.model("Setting", settingSchema);
export const PromotionalBannerModel = mongoose.model("PromotionalBanner", promotionalBannerSchema, "promotional_banners");
export const MarketingSignupModel = mongoose.model("MarketingSignup", marketingSignupSchema, "marketing_signups");
export const ServiceAreaInterestModel = mongoose.model("ServiceAreaInterest", serviceAreaInterestSchema, "service_area_interests");
export const AdminOrderMetadataModel = mongoose.model("AdminOrderMetadata", adminOrderMetadataSchema, "admin_order_metadata");
export const RealizedFinanceAdjustmentModel = mongoose.model("RealizedFinanceAdjustment", realizedFinanceAdjustmentSchema, "realized_finance_adjustments");
export const AdminAuditLogModel = mongoose.model("AdminAuditLog", adminAuditLogSchema, "admin_audit_logs");
export const NotificationCampaignModel = mongoose.model("NotificationCampaign", notificationCampaignSchema, "notification_campaigns");
export const TranslationCacheModel = mongoose.model("TranslationCache", translationCacheSchema, "translation_cache");

export type UserDoc = InferSchemaType<typeof userSchema> & { id: string; _id: string };

/** Assign a permanent customer identity when an account acts as a customer. */
export async function ensureDarjiCustomerId(userId: string) {
  const user = await UserModel.findById(userId).select("darjiCustomerId");
  if (!user) return null;
  if (user.darjiCustomerId) return String(user.darjiCustomerId);

  const darjiCustomerId = await nextDarjiId("CUS");
  const updated = await UserModel.findOneAndUpdate(
    {
      _id: userId,
      $or: [
        { darjiCustomerId: { $exists: false } },
        { darjiCustomerId: null },
        { darjiCustomerId: "" }
      ]
    },
    { $set: { darjiCustomerId } },
    { returnDocument: "after" }
  ).select("darjiCustomerId");

  if (updated?.darjiCustomerId) return String(updated.darjiCustomerId);
  const current = await UserModel.findById(userId).select("darjiCustomerId");
  return current?.darjiCustomerId ? String(current.darjiCustomerId) : null;
}

type DarjiIdBackfillJob = {
  model: mongoose.Model<any>;
  field: string;
  prefix: DarjiIdPrefix;
  filter?: Record<string, unknown>;
};

/** Assign permanent public IDs to records created before the Darji ID system. */
export async function backfillDarjiIds() {
  const jobs: DarjiIdBackfillJob[] = [
    { model: UserModel, field: "darjiCustomerId", prefix: "CUS", filter: { role: "CUSTOMER" } },
    { model: UserModel, field: "darjiAdminId", prefix: "ADM", filter: { role: { $in: ["ADMIN", "SUPER_ADMIN"] } } },
    { model: AddressModel, field: "darjiId", prefix: "ADR" },
    { model: ServiceCategoryModel, field: "darjiId", prefix: "SGC" },
    { model: ServiceModel, field: "darjiId", prefix: "SRV" },
    { model: OrderModel, field: "darjiId", prefix: "ORD" },
    { model: TailorModel, field: "darjiTailorId", prefix: "TLR" },
    { model: DeliveryPartnerModel, field: "darjiPartnerId", prefix: "DPP" },
    { model: PaymentModel, field: "darjiId", prefix: "PAY" },
    { model: CouponModel, field: "darjiId", prefix: "CPN" },
    { model: NotificationModel, field: "darjiId", prefix: "NTF" },
    { model: ReviewModel, field: "darjiId", prefix: "RVW" },
    { model: WalletModel, field: "darjiId", prefix: "WLT" },
    { model: WalletTransactionModel, field: "darjiId", prefix: "WTX" },
    { model: TransactionModel, field: "darjiId", prefix: "TXN" },
    { model: SupportTicketModel, field: "darjiId", prefix: "TKT" },
    { model: BugReportModel, field: "darjiId", prefix: "BUG" },
    { model: AccountChangeRequestModel, field: "darjiId", prefix: "CRQ" },
    { model: TailoringRequestModel, field: "darjiId", prefix: "TRQ" },
    { model: TailorQuoteModel, field: "darjiId", prefix: "QUO" },
    { model: DeliveryRequestModel, field: "darjiId", prefix: "DRQ" },
    { model: DeliveryBatchModel, field: "darjiId", prefix: "DBT" }
  ];

  let assigned = 0;
  for (const job of jobs) {
    const missingId = { $or: [{ [job.field]: { $exists: false } }, { [job.field]: null }, { [job.field]: "" }] };
    const records = await job.model.find({ ...job.filter, ...missingId }).select({ _id: 1 }).lean();

    for (const record of records) {
      const result = await job.model.updateOne(
        { _id: record._id, ...job.filter, ...missingId },
        { $set: { [job.field]: await nextDarjiId(job.prefix) } }
      );
      assigned += result.modifiedCount;
    }
  }

  // Customer identity follows customer activity, not only the account's
  // current primary role. Repair legacy and cross-role customer accounts.
  const customerActivityIds = [...new Set((await Promise.all([
    OrderModel.distinct("customerId"),
    TailoringRequestModel.distinct("customerId"),
    MeasurementVisitModel.distinct("customerId")
  ])).flat().map((id) => String(id ?? "")).filter(Boolean))];
  for (const userId of customerActivityIds) {
    const missing = await UserModel.exists({
      _id: userId,
      $or: [{ darjiCustomerId: { $exists: false } }, { darjiCustomerId: null }, { darjiCustomerId: "" }]
    });
    if (!missing) continue;
    if (await ensureDarjiCustomerId(userId)) assigned += 1;
  }

  if (assigned) console.log(`Assigned Darji IDs to ${assigned} existing record(s).`);
  return assigned;
}

