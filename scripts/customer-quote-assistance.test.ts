import assert from "node:assert/strict";
import { test } from "node:test";
import { ASSISTANCE_PHONE_URL, assistanceWhatsAppUrl, openAssistanceLink, quoteExperience, quoteWaitProgress, quoteWaitStart } from "../apps/customer-app/src/features/quotes/quote-assistance";

test("initial search lasts 90 seconds and an early quote opens existing selection", () => {
  const start = 1_000_000;
  assert.equal(quoteWaitProgress(start, start), 0);
  assert.equal(quoteWaitProgress(start, start + 45_000), 50);
  assert.equal(quoteExperience(0, false, false), "waiting");
  assert.equal(quoteExperience(1, false, false), "quotes");
  assert.ok(quoteWaitProgress(start, start + 89_999) < 100);
  assert.equal(quoteWaitProgress(start, start + 90_000), 100);
  assert.equal(quoteExperience(0, true, false), "assistance");
});

test("late quotes remain discoverable without dismissing assistance until customer chooses", () => {
  assert.equal(quoteExperience(1, true, false), "assistance");
  assert.equal(quoteExperience(1, true, true), "quotes");
  assert.equal(quoteExperience(0, true, true), "assistance");
});

test("returning from home or another app does not restart an expired saved request", () => {
  const createdAt = "2026-12-02T10:00:00Z";
  const now = Date.parse(createdAt) + 120_000;
  const start = quoteWaitStart(createdAt, now, now);
  assert.equal(quoteWaitProgress(start, now), 100);
  assert.equal(quoteWaitStart(undefined, 100, 200), 100);
  assert.equal(quoteWaitStart("invalid", 100, 200), 100);
  assert.equal(quoteWaitProgress(200, 100), 0);
  assert.equal(quoteWaitStart("2099-01-01", 100, 200), 200);
});

test("WhatsApp uses official number and full, safely encoded request ID", () => {
  const id = "request-123 & customer/456";
  const url = new URL(assistanceWhatsAppUrl(id));
  assert.equal(url.origin + url.pathname, "https://wa.me/919625917902");
  assert.equal(url.searchParams.get("text"), `Hello Team Darji! I have submitted a tailoring request and would like assistance with my booking. My Request ID is ${id}.`);
  for (const value of [undefined, "", "  "]) {
    const message = new URL(assistanceWhatsAppUrl(value)).searchParams.get("text")!;
    assert.ok(!message.includes("undefined"));
    assert.ok(!message.includes("Request ID"));
  }
});

test("call and WhatsApp hand off correctly; unavailable apps return a recoverable result", async () => {
  const opened: string[] = [];
  const opener = async (url: string) => { opened.push(url); };
  assert.equal(await openAssistanceLink(ASSISTANCE_PHONE_URL, opener), true);
  assert.equal(opened[0], "tel:+919625917902");
  const whatsapp = assistanceWhatsAppUrl("request-1");
  assert.equal(await openAssistanceLink(whatsapp, opener), true);
  assert.equal(opened[1], whatsapp);
  assert.equal(await openAssistanceLink(whatsapp, async () => { throw new Error("No handler"); }), false);
});
