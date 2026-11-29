import { Router, urlencoded } from "express";
import { otpRuntimeStatus } from "../services/otp.service.js";
import { adminMeasurementVisitDetailController, tailorActivityController } from "../controllers/tailor-activity.controller.js";
import { otpDeliveryCallbackController, otpDeliveryCallbackSetupController, otpDeliveryHistoryController } from "../controllers/otp-delivery.controller.js";
import { createAdminLiveAlertEmailTestController, getAdminLiveAlertEmailSettingsController, updateAdminLiveAlertEmailSettingsController } from "../controllers/admin-alert-email.controller.js";
import { completeAdminLiveAlertGmailOAuthController, disconnectAdminLiveAlertGmailController, getAdminLiveAlertGmailStatusController, startAdminLiveAlertGmailOAuthController } from "../controllers/admin-alert-email-gmail.controller.js";
import { completeAdminGoogleSignInController, startAdminGoogleSignInController } from "../controllers/admin-google-auth.controller.js";
import { createAdminAccessController, deleteAdminAccessController, listAdminAccessController } from "../controllers/admin-access.controller.js";
import { env } from "../env.js";
import { logoutController, meController, refreshController, requestOtpController, verifyOtpController, updateMeController } from "../controllers/auth.controller.js";
import {
  analyticsController,
  adminCreateOrderController,
  dashboardAnalyticsController,
  listAdminActivityLogsController,
  listAdminOrderMetadataController,
  updateAdminOrderMetadataController,
  downloadAdminOrderImagesController,
  downloadAdminOrderInvoiceController,
  listAdminOrderQuotesController,
  updateAdminOrderQuoteController,
  updateAdminOrderPricingController,
  updateRealizedFinanceAdjustmentController,
  listAdminAssignmentCandidatesController,
  reportAdminOrderIssueController,
  deleteAdminOrderController,
  updateAdminTailorProfileController,
  updateAdminDeliveryProfileController,
  listAdminPartnerProfileChangeLogController,
  systemHealthController,
  assignOrderController,
  catalogController,
  createAddressController,
  createCouponController,
  updateCouponController,
  deleteCouponController,
  createOrderController,
  createReviewController,
  createMarketingSignupController,
  listMarketingSignupsController,
  customerWebsiteSliderController,
  listMyTailorReviewsController,
  listAdminReviewsController,
  toggleReviewFeaturedController,
  toggleReviewHiddenController,
  deleteReviewController,
  listFeaturedReviewsController,
  createSupportTicketController,
  updateSupportTicketController,
  createBugReportController,
  listBugReportsController,
  updateBugReportController,
  createAccountChangeRequestController,
  createPublicAccountDeletionRequestController,
  listAccountChangeRequestsController,
  approveAccountChangeRequestController,
  rejectAccountChangeRequestController,
  getTailorTutorialMediaController,
  getSupportStatsController,
  addSupportTicketMessageController,
  addBugReportMessageController,
  addChangeRequestMessageController,
  adminCreatePayoutController,
  adminFinancialLedgerController,
  adminWalletDetailController,
  adminWalletPayoutsController,
  listAdminDeliveryBatchesController,
  notifyDeliveryBatchController,
  listOperationalAlertsController,
  updateOperationalAlertController,
  deleteOperationalAlertController,
  getOrderController,
  getDeliveryFareSettingsController,
  listAddressesController,
  listCouponsController,
  listCouponRedemptionsController,
  listDeliveryPartnersController,
  checkDeliveryEmailAvailabilityController,
  listNotificationsController,
  listOrdersController,
  listSupportTicketsController,
  listTailorsController,
  listUsersController,
  getAdminCustomerProfileController,
  markPaymentPaidController,
  moderateUserController,
  deleteAdminAccountController,
  paymentsController,
  festivalThemeController,
  platformStatusController,
  reassignDeliveryBatchTaskController,
  reviewDeliveryVerificationController,
  reviewTailorVerificationController,
  registerFcmTokenController,
  resetEverythingDataController,
  resetOrderRequestBatchDataController,
  saveDeliveryVerificationDraftController,
  settingsController,
  submitDeliveryVerificationController,
  transactionsController,
  updateDeliveryAvailabilityController,
  updateDeliveryFareSettingsController,
  updateDeliveryProfileController,
  updateOrderStatusController,
  updateAdminOrderCancellationReasonController,
  updatePlatformStatusController,
  updateFestivalThemeController,
  updateSettingController,
  updateTailorAvailabilityController,
  updateTailorProfileController,
  uploadAdminMedia,
  uploadAdminMediaController,
  uploadDeliveryAvatar,
  uploadDeliveryAvatarController,
  uploadDeliveryVerificationMedia,
  uploadDeliveryVerificationMediaController,
  saveTailorVerificationDraftController,
  submitTailorVerificationController,
  uploadTailorAvatar,
  uploadTailorAvatarController,
  uploadTailorVerificationMedia,
  uploadTailorVerificationMediaController,
  uploadTailorSamplesController,
  reviewTailorSampleController,
  deleteTailorSampleController,
  walletController,
  reverseGeocodeController,
  updateRiderLocationController,
  updateCustomerCurrentLocationController,
  serviceAvailabilityController,
  forwardGeocodeController,
  createServiceAreaInterestController,
  listServiceAreaInterestsController,
  serviceAreaConfigController,
  updateServiceAreaConfigController
} from "../controllers/resource.controller.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { auditAdminMutation } from "../middleware/admin-audit.js";
import { notificationRoutes } from "./notificationRoutes.js";
import { createPromotionalBannerController, deletePromotionalBannerController, listAdminPromotionalBannersController, listEligiblePromotionalBannersController, reorderPromotionalBannersController, updatePromotionalBannerController, uploadPromotionalBannerImage, uploadPromotionalBannerImageController } from "../controllers/promotional-banner.controller.js";
import { pushRuntimeStatus } from "../services/push.service.js";
import { translateController } from "../controllers/translation.controller.js";
import {
  acceptMeasurementVisitController,
  adminAssignMeasurementVisitController,
  declineMeasurementVisitController,
  getMeasurementVisitOtpController,
  getMeasurementVisitOtpForRequestController,
  listMeasurementVisitsController,
  verifyMeasurementVisitOtpController,
  submitMeasurementVisitController,
  updateTailorMeasurementCapabilitiesController
} from "../controllers/measurement.controller.js";
import {
  createTailoringRequestController,
  acceptDeliveryRequestController,
  cancelTailoringRequestController,
  updateAdminTailoringCancellationReasonController,
  cancelDeliveryRetryController,
  confirmDeliveryCashCollectionController,
  declineTailoringRequestController,
  failDeliveryTaskController,
  getDeliveryRequestController,
  getDeliveryTaskOtpsController,
  listDeliveryRescheduleOptionsController,
  listDeliveryRetriesController,
  listDeliveryRequestsController,
  resolveDeliveryRetryController,
  rescheduleDeliveryTaskController,
  rejectDeliveryRequestController,
  alertNoQuoteWaitController,
  createTailorQuoteController,
  deleteOwnTailorQuoteController,
  getTailoringRequestController,
  listTailorQuotesController,
  listTailoringRequestsController,
  selectTailorQuoteController,
  saveDeliveryTaskPhotosController,
  startTailoringCheckoutController,
  recoverTailoringCheckoutController,
  razorpayWebhookController,
  updateDeliveryTaskStatusController,
  retryDeliveryTaskNowController,
  verifyDeliveryTaskOtpController,
  verifyTailoringCheckoutController,
  updateTailoringWorkStatusController,
  updateTailoringMeasurementBypassController,
  manuallyCompleteTailoringRequestController,
  uploadTailoringMedia,
  uploadTailoringAuditMediaController,
  deleteTailoringAuditMediaController,
  uploadTailoringMediaController,
  watchDeliveryRequestsController,
  watchTailoringRequestsController
} from "../controllers/request.controller.js";

export const router = Router();

router.post("/payments/razorpay/webhook", razorpayWebhookController);
router.post("/webhooks/2factor/otp", urlencoded({ extended: false, limit: "16kb" }), otpDeliveryCallbackController);
router.get("/admin/otp-deliveries", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), otpDeliveryHistoryController);
router.get("/admin/otp-deliveries/callback-setup", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), otpDeliveryCallbackSetupController);
router.get("/admin/tailors/:id/activity", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), tailorActivityController);
router.get("/admin/measurement-visits/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminMeasurementVisitDetailController);

router.get("/health", (_req, res) => res.json({
  data: {
    ok: true,
    service: "darji-backend",
    otp: otpRuntimeStatus(),
    checkoutBuild: "async-confirmation-v3",
    paymentMode: !env.RAZORPAY_KEY_ID ? "unconfigured" : env.RAZORPAY_KEY_ID.startsWith("rzp_test_") ? "test" : "live",
    razorpayWebhookConfigured: Boolean(env.RAZORPAY_WEBHOOK_SECRET),
    push: pushRuntimeStatus()
  }
}));
router.get("/platform-status", platformStatusController);
router.get("/festival-theme", festivalThemeController);
router.get("/promotional-banners", listEligiblePromotionalBannersController);
router.get("/service-availability", serviceAvailabilityController);
router.get("/location/geocode", requireAuth, forwardGeocodeController);
router.get("/settings/customer-website-slider", customerWebsiteSliderController);
router.post(
  "/marketing-signups",
  rateLimit({ keyPrefix: "marketing-signups", windowMs: 60 * 60 * 1000, max: 20 }),
  createMarketingSignupController
);
router.post("/auth/request-otp", rateLimit({ keyPrefix: "auth-otp-request", windowMs: 10 * 60 * 1000, max: 10 }), requestOtpController);
router.post("/auth/verify-otp", rateLimit({ keyPrefix: "auth-otp-verify", windowMs: 10 * 60 * 1000, max: 20 }), verifyOtpController);
router.get("/auth/admin/google/start", rateLimit({ keyPrefix: "admin-google-start", windowMs: 10 * 60 * 1000, max: 20 }), startAdminGoogleSignInController);
router.post("/auth/admin/google/exchange", rateLimit({ keyPrefix: "admin-google-exchange", windowMs: 10 * 60 * 1000, max: 10 }), completeAdminGoogleSignInController);
router.post("/auth/refresh", refreshController);
router.post("/auth/logout", requireAuth, logoutController);
router.get("/auth/me", requireAuth, meController);
router.patch("/auth/me", requireAuth, updateMeController);
router.patch("/customers/me/location", requireAuth, requireRole("CUSTOMER"), updateCustomerCurrentLocationController);
router.post("/service-area-interests", requireAuth, rateLimit({ keyPrefix: "service-area-interest", windowMs: 60 * 60 * 1000, max: 10 }), createServiceAreaInterestController);
router.post(
  "/translation/translate",
  requireAuth,
  rateLimit({ keyPrefix: "translation", windowMs: 60 * 1000, max: 30 }),
  translateController
);
router.get("/catalog", catalogController);
router.use(auditAdminMutation);

router.post(
  "/tailoring-requests/media",
  requireAuth,
  requireRole("CUSTOMER", "TAILOR", "ADMIN"),
  rateLimit({ keyPrefix: "tailoring-media", windowMs: 15 * 60 * 1000, max: 10 }),
  uploadTailoringMedia,
  uploadTailoringMediaController
);
router.post("/tailoring-requests", requireAuth, requireRole("CUSTOMER", "ADMIN"), createTailoringRequestController);
router.get("/tailoring-requests", requireAuth, requireRole("CUSTOMER", "TAILOR", "ADMIN"), listTailoringRequestsController);
router.get("/tailoring-requests/events/watch", requireAuth, requireRole("TAILOR", "ADMIN"), watchTailoringRequestsController);
router.get("/tailoring-requests/:id", requireAuth, requireRole("CUSTOMER", "TAILOR", "ADMIN"), getTailoringRequestController);
router.post("/tailoring-requests/:id/audit-media", requireAuth, requireRole("TAILOR", "ADMIN"), uploadTailoringMedia, uploadTailoringAuditMediaController);
router.delete("/tailoring-requests/:id/audit-media", requireAuth, requireRole("TAILOR", "ADMIN"), deleteTailoringAuditMediaController);
router.patch("/tailoring-requests/:id/work-status", requireAuth, requireRole("TAILOR", "ADMIN"), updateTailoringWorkStatusController);
router.post("/tailoring-requests/:id/checkout", requireAuth, requireRole("CUSTOMER", "ADMIN"), startTailoringCheckoutController);
router.get("/tailoring-requests/:id/checkout/status", requireAuth, requireRole("CUSTOMER", "ADMIN"), recoverTailoringCheckoutController);
router.post("/tailoring-requests/:id/checkout/verify", requireAuth, requireRole("CUSTOMER", "ADMIN"), verifyTailoringCheckoutController);
router.post("/tailoring-requests/:id/cancel", requireAuth, requireRole("CUSTOMER", "ADMIN", "SUPER_ADMIN"), cancelTailoringRequestController);
router.patch("/admin/tailoring-requests/:id/cancellation-reason", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminTailoringCancellationReasonController);
router.post("/tailoring-requests/:id/decline", requireAuth, requireRole("TAILOR", "ADMIN"), declineTailoringRequestController);
router.post("/tailoring-requests/:id/no-quote-alert", requireAuth, requireRole("CUSTOMER", "ADMIN"), alertNoQuoteWaitController);
router.get("/tailoring-requests/:id/quotes", requireAuth, requireRole("CUSTOMER", "TAILOR", "ADMIN"), listTailorQuotesController);
router.post("/tailoring-requests/:id/quotes", requireAuth, requireRole("TAILOR", "ADMIN"), createTailorQuoteController);
router.delete("/tailoring-requests/:id/quotes/:quoteId", requireAuth, requireRole("TAILOR"), deleteOwnTailorQuoteController);
router.post("/tailoring-requests/:id/quotes/:quoteId/select", requireAuth, requireRole("CUSTOMER", "ADMIN"), selectTailorQuoteController);
router.patch("/admin/tailoring-requests/:id/measurement-bypass", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateTailoringMeasurementBypassController);
router.post("/admin/tailoring-requests/:id/manual-complete", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), manuallyCompleteTailoringRequestController);

router.get("/measurement-visits", requireAuth, requireRole("TAILOR", "ADMIN", "SUPER_ADMIN"), listMeasurementVisitsController);
router.get("/measurement-visits/:id/otp", requireAuth, requireRole("CUSTOMER", "ADMIN", "SUPER_ADMIN"), getMeasurementVisitOtpController);
router.get("/tailoring-requests/:requestId/measurement-visit/otp", requireAuth, requireRole("CUSTOMER", "ADMIN", "SUPER_ADMIN"), getMeasurementVisitOtpForRequestController);
router.post("/measurement-visits/:id/accept", requireAuth, requireRole("TAILOR"), acceptMeasurementVisitController);
router.post("/measurement-visits/:id/decline", requireAuth, requireRole("TAILOR"), declineMeasurementVisitController);
router.post("/measurement-visits/:id/verify-otp", requireAuth, requireRole("TAILOR"), verifyMeasurementVisitOtpController);
router.post("/measurement-visits/:id/submit", requireAuth, requireRole("TAILOR"), submitMeasurementVisitController);
router.patch("/admin/measurement-visits/:id/assign", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminAssignMeasurementVisitController);
router.patch("/tailors/me/measurement-capabilities", requireAuth, requireRole("TAILOR"), updateTailorMeasurementCapabilitiesController);

router.get("/delivery-requests", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), listDeliveryRequestsController);
router.get("/delivery-requests/order/:orderId/otps", requireAuth, requireRole("CUSTOMER", "TAILOR", "ADMIN", "SUPER_ADMIN"), getDeliveryTaskOtpsController);
router.post("/delivery-requests/media", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), uploadTailoringMedia, uploadTailoringMediaController);
router.get("/delivery-requests/events/watch", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), watchDeliveryRequestsController);
router.get("/delivery-requests/:id/reschedule-options", requireAuth, requireRole("CUSTOMER", "ADMIN"), listDeliveryRescheduleOptionsController);
router.patch("/delivery-requests/:id/reschedule", requireAuth, requireRole("CUSTOMER", "ADMIN"), rescheduleDeliveryTaskController);
router.get("/delivery-requests/:id", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), getDeliveryRequestController);
router.post("/delivery-requests/:id/accept", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), acceptDeliveryRequestController);
router.post("/delivery-requests/:id/reject", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), rejectDeliveryRequestController);
router.post("/delivery-requests/:id/verify-otp", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), verifyDeliveryTaskOtpController);
router.patch("/delivery-requests/:id/photos", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), saveDeliveryTaskPhotosController);
router.patch("/delivery-requests/:id/cash-collection", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), confirmDeliveryCashCollectionController);
router.patch("/delivery-requests/:id/status", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), updateDeliveryTaskStatusController);
router.post("/delivery-requests/:id/fail", requireAuth, requireRole("DELIVERY_PARTNER", "ADMIN"), failDeliveryTaskController);
router.get("/admin/delivery-retries", requireAuth, requireRole("ADMIN"), listDeliveryRetriesController);
router.patch("/admin/delivery-retries/:id/retry-now", requireAuth, requireRole("ADMIN"), retryDeliveryTaskNowController);
router.patch("/admin/delivery-retries/:id/resolve", requireAuth, requireRole("ADMIN"), resolveDeliveryRetryController);
router.patch("/admin/delivery-retries/:id/cancel", requireAuth, requireRole("ADMIN"), cancelDeliveryRetryController);
router.get("/admin/delivery-batches", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminDeliveryBatchesController);
router.post("/admin/delivery-batches/:batchId/notify", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), notifyDeliveryBatchController);
router.patch("/admin/delivery-batches/tasks/:taskId", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), reassignDeliveryBatchTaskController);
router.get("/admin/operational-alerts", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listOperationalAlertsController);
router.get("/admin/live-alert-email-settings", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), getAdminLiveAlertEmailSettingsController);
router.put("/admin/live-alert-email-settings", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminLiveAlertEmailSettingsController);
router.post("/admin/live-alert-email-test", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), createAdminLiveAlertEmailTestController);
router.get("/admin/live-alert-email-gmail/callback", completeAdminLiveAlertGmailOAuthController);
router.get("/admin/live-alert-email-gmail/status", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), getAdminLiveAlertGmailStatusController);
router.get("/admin/live-alert-email-gmail/connect", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), startAdminLiveAlertGmailOAuthController);
router.delete("/admin/live-alert-email-gmail", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), disconnectAdminLiveAlertGmailController);
router.patch("/admin/operational-alerts/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateOperationalAlertController);
router.delete("/admin/operational-alerts/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteOperationalAlertController);
router.post("/admin/development/reset-orders", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), resetOrderRequestBatchDataController);
router.post("/admin/development/reset-everything", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), resetEverythingDataController);

router.get("/addresses", requireAuth, listAddressesController);
router.post("/addresses", requireAuth, createAddressController);

router.get("/orders", requireAuth, listOrdersController);
router.post("/orders", requireAuth, requireRole("CUSTOMER", "ADMIN", "SUPER_ADMIN"), createOrderController);
router.post("/admin/orders", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminCreateOrderController);
router.get("/orders/:id", requireAuth, getOrderController);
router.patch("/orders/:id/status", requireAuth, requireRole("TAILOR", "DELIVERY_PARTNER", "ADMIN", "SUPER_ADMIN"), updateOrderStatusController);
router.patch("/admin/orders/:id/cancellation-reason", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminOrderCancellationReasonController);
router.patch("/orders/:id/assign", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), assignOrderController);
router.get("/admin/orders/:id/images.zip", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), downloadAdminOrderImagesController);
router.get("/admin/orders/:id/invoice.pdf", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), downloadAdminOrderInvoiceController);
router.get("/admin/orders/:id/quotes", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminOrderQuotesController);
router.patch("/admin/orders/:id/quotes/:quoteId", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminOrderQuoteController);
router.patch("/admin/orders/:id/pricing", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminOrderPricingController);
router.patch("/admin/orders/:id/realized-finance", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateRealizedFinanceAdjustmentController);
router.get("/admin/assignment-candidates", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminAssignmentCandidatesController);
router.post("/admin/orders/:id/issues", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), reportAdminOrderIssueController);
router.delete("/admin/orders/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteAdminOrderController);

router.get("/tailors", requireAuth, listTailorsController);
router.get("/tailors/tutorial-media", requireAuth, requireRole("TAILOR", "ADMIN", "SUPER_ADMIN"), getTailorTutorialMediaController);
router.patch("/tailors/:id/verification-review", requireAuth, requireRole("ADMIN"), reviewTailorVerificationController);
router.patch("/admin/tailors/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminTailorProfileController);
router.get("/admin/tailors/:id/change-log", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminPartnerProfileChangeLogController);
router.patch("/tailors/me/availability", requireAuth, requireRole("TAILOR"), updateTailorAvailabilityController);
router.patch("/tailors/me/profile", requireAuth, requireRole("TAILOR"), updateTailorProfileController);
router.patch("/tailors/me/verification-draft", requireAuth, requireRole("TAILOR"), saveTailorVerificationDraftController);
router.post("/tailors/me/verification", requireAuth, requireRole("TAILOR"), submitTailorVerificationController);
router.post("/tailors/me/avatar", requireAuth, requireRole("TAILOR"), uploadTailorAvatar, uploadTailorAvatarController);
router.post("/tailors/me/verification-media", requireAuth, requireRole("TAILOR"), uploadTailorVerificationMedia, uploadTailorVerificationMediaController);
router.post("/tailors/me/samples", requireAuth, requireRole("TAILOR"), uploadTailorVerificationMedia, uploadTailorSamplesController);
router.delete("/tailors/me/samples/:sampleId", requireAuth, requireRole("TAILOR"), deleteTailorSampleController);
router.patch("/tailors/:tailorId/samples/:sampleId", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), reviewTailorSampleController);

router.get("/delivery-partners", requireAuth, listDeliveryPartnersController);
router.patch("/delivery-partners/:id/verification-review", requireAuth, requireRole("ADMIN"), reviewDeliveryVerificationController);
router.patch("/admin/delivery-partners/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminDeliveryProfileController);
router.get("/admin/delivery-partners/:id/change-log", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminPartnerProfileChangeLogController);
router.patch("/delivery-partners/me/availability", requireAuth, requireRole("DELIVERY_PARTNER"), updateDeliveryAvailabilityController);
router.patch("/delivery-partners/me/location", requireAuth, requireRole("DELIVERY_PARTNER"), updateRiderLocationController);
router.get("/location/reverse-geocode", requireAuth, reverseGeocodeController);
router.patch("/delivery-partners/me/profile", requireAuth, requireRole("DELIVERY_PARTNER"), updateDeliveryProfileController);
router.get("/delivery-partners/me/email-availability", requireAuth, requireRole("DELIVERY_PARTNER"), checkDeliveryEmailAvailabilityController);
router.patch("/delivery-partners/me/verification-draft", requireAuth, requireRole("DELIVERY_PARTNER"), saveDeliveryVerificationDraftController);
router.post("/delivery-partners/me/verification", requireAuth, requireRole("DELIVERY_PARTNER"), submitDeliveryVerificationController);
router.post("/delivery-partners/me/avatar", requireAuth, requireRole("DELIVERY_PARTNER"), uploadDeliveryAvatar, uploadDeliveryAvatarController);
router.post("/delivery-partners/me/verification-media", requireAuth, requireRole("DELIVERY_PARTNER"), uploadDeliveryVerificationMedia, uploadDeliveryVerificationMediaController);

router.get("/payments", requireAuth, paymentsController);
router.post("/payments/:id/success", requireAuth, requireRole("ADMIN"), markPaymentPaidController);
router.get("/notifications", requireAuth, listNotificationsController);
router.post("/notifications/fcm-token", requireAuth, registerFcmTokenController);
router.use("/notifications", notificationRoutes);
router.post("/reviews", requireAuth, createReviewController);
router.get("/tailors/me/reviews", requireAuth, requireRole("TAILOR"), listMyTailorReviewsController);
router.get("/reviews/featured", listFeaturedReviewsController);
router.get("/admin/reviews", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminReviewsController);
router.patch("/admin/reviews/:id/featured", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), toggleReviewFeaturedController);
router.patch("/admin/reviews/:id/hidden", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), toggleReviewHiddenController);
router.delete("/admin/reviews/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteReviewController);
router.get("/wallet", requireAuth, walletController);
router.get("/transactions", requireAuth, transactionsController);
router.get("/admin/wallet-payouts", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminWalletPayoutsController);
router.get("/admin/financial-ledger", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminFinancialLedgerController);
router.get("/admin/wallets/:userId", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminWalletDetailController);
router.post("/admin/wallet-payouts", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), adminCreatePayoutController);
router.delete("/admin/users/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteAdminAccountController);
router.put("/admin/platform-status", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updatePlatformStatusController);
router.put("/admin/festival-theme", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateFestivalThemeController);
router.get("/admin/promotional-banners", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminPromotionalBannersController);
router.post("/admin/promotional-banners/media", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), uploadPromotionalBannerImage, uploadPromotionalBannerImageController);
router.post("/admin/promotional-banners", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), createPromotionalBannerController);
router.put("/admin/promotional-banners/reorder", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), reorderPromotionalBannersController);
router.put("/admin/promotional-banners/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updatePromotionalBannerController);
router.delete("/admin/promotional-banners/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deletePromotionalBannerController);
router.get("/admin/service-areas", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), serviceAreaConfigController);
router.put("/admin/service-areas", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateServiceAreaConfigController);
router.get("/admin/service-area-interests", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listServiceAreaInterestsController);
router.get("/settings/delivery-fares", requireAuth, getDeliveryFareSettingsController);
router.put("/settings/delivery-fares", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateDeliveryFareSettingsController);
router.post("/admin/media", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), uploadAdminMedia, uploadAdminMediaController);
router.get("/support/stats", requireAuth, requireRole("ADMIN"), getSupportStatsController);
router.get("/support", requireAuth, listSupportTicketsController);
router.post("/support", requireAuth, createSupportTicketController);
router.patch("/support/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateSupportTicketController);
router.post("/support/:id/messages", requireAuth, addSupportTicketMessageController);

router.post("/support/bug-reports", requireAuth, createBugReportController);
router.get("/support/bug-reports", requireAuth, listBugReportsController);
router.patch("/support/bug-reports/:id", requireAuth, requireRole("ADMIN"), updateBugReportController);
router.post("/support/bug-reports/:id/messages", requireAuth, addBugReportMessageController);

router.post("/support/change-requests", requireAuth, createAccountChangeRequestController);
router.post(
  "/account-deletion-requests",
  rateLimit({ keyPrefix: "account-deletion-request", windowMs: 60 * 60 * 1000, max: 5 }),
  createPublicAccountDeletionRequestController
);
router.get("/support/change-requests", requireAuth, listAccountChangeRequestsController);
router.patch("/support/change-requests/:id/approve", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), approveAccountChangeRequestController);
router.patch("/support/change-requests/:id/reject", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), rejectAccountChangeRequestController);
router.post("/support/change-requests/:id/messages", requireAuth, addChangeRequestMessageController);

router.get("/coupons", requireAuth, listCouponsController);
router.get("/coupons/:id/redemptions", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listCouponRedemptionsController);
router.post("/coupons", requireAuth, requireRole("ADMIN"), createCouponController);
router.patch("/coupons/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateCouponController);
router.delete("/coupons/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteCouponController);

router.get("/analytics", requireAuth, requireRole("ADMIN"), analyticsController);
router.get("/admin/analytics/dashboard", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), dashboardAnalyticsController);
router.get("/admin/activity-logs", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminActivityLogsController);
router.get("/admin/order-metadata", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminOrderMetadataController);
router.patch("/admin/orders/:id/metadata", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateAdminOrderMetadataController);
router.get("/admin/system-health", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), systemHealthController);
router.get("/users", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listUsersController);
router.get("/admin/customers/:id/profile", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), getAdminCustomerProfileController);
router.get("/admin/access", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listAdminAccessController);
router.post("/admin/access", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), createAdminAccessController);
router.delete("/admin/access/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteAdminAccessController);
router.patch("/users/:id/moderation", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), moderateUserController);
router.delete("/users/:id", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), deleteAdminAccountController);
router.get("/settings", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), settingsController);
router.get("/admin/marketing-signups", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), listMarketingSignupsController);
router.put("/settings/:key", requireAuth, requireRole("ADMIN", "SUPER_ADMIN"), updateSettingController);
