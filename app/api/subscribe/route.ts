import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_AUDIENCE_ID =
  process.env.RESEND_AUDIENCE_ID || "7c35e901-057c-43ce-8028-3d2c64bc85d6";

// This route only captures signups. It does not send any email.
// Automated sending (welcome mail or the weekly digest) is not enabled yet.

function successMessage(email: string) {
  return `${email} is on the list for the weekly breaking-changes digest. We will start sending it once the digest is ready. You can unsubscribe at any time.`;
}

async function addToResendAudience(params: {
  resendKey: string;
  audienceId: string;
  email: string;
  firstName: string;
  lastName: string;
}): Promise<boolean> {
  const { resendKey, audienceId, email, firstName, lastName } = params;
  const headers = {
    Authorization: `Bearer ${resendKey}`,
    "Content-Type": "application/json"
  };

  try {
    const audienceRes = await fetch(
      `https://api.resend.com/audiences/${audienceId}/contacts`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          email,
          unsubscribed: false,
          first_name: firstName,
          last_name: lastName
        })
      }
    );
    if (audienceRes.ok) return true;

    // Fallback to the /contacts endpoint with a segments array
    const fallbackRes = await fetch("https://api.resend.com/contacts", {
      method: "POST",
      headers,
      body: JSON.stringify({
        email,
        unsubscribed: false,
        first_name: firstName,
        last_name: lastName,
        segments: [{ id: audienceId }]
      })
    });
    return fallbackRes.ok;
  } catch {
    return false;
  }
}

async function writeTmpRecord(record: Record<string, unknown>): Promise<boolean> {
  try {
    const tmpFile = path.join("/tmp", "agentbreakwatch-subscriptions.json");
    let existing: unknown[] = [];
    try {
      const raw = await fs.readFile(tmpFile, "utf8");
      const parsed = JSON.parse(raw);
      existing = Array.isArray(parsed) ? parsed : [];
    } catch {
      existing = [];
    }
    existing.push(record);
    await fs.writeFile(tmpFile, JSON.stringify(existing, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    // Honeypot: real users never see or fill these fields.
    const honeypot =
      (typeof body?.website === "string" && body.website.trim()) ||
      (typeof body?.company_url === "string" && body.company_url.trim());
    if (honeypot) {
      return NextResponse.json({
        ok: true,
        message: "You are on the list for the weekly breaking-changes digest."
      });
    }

    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const plan = typeof body?.plan === "string" ? body.plan.trim() : "free";
    const source = typeof body?.source === "string" ? body.source.trim() : "web";
    const rawPackages = Array.isArray(body?.packages)
      ? body.packages.map((p: unknown) => String(p).trim()).filter(Boolean)
      : typeof body?.packages === "string"
      ? body.packages
          .split(",")
          .map((p: string) => p.trim())
          .filter(Boolean)
      : [];
    const webhookUrl = typeof body?.webhookUrl === "string" ? body.webhookUrl.trim() : "";

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { ok: false, error: "Please enter a valid developer email address." },
        { status: 400 }
      );
    }

    const watchedPackages =
      rawPackages.length > 0
        ? Array.from(new Set<string>(rawPackages))
        : ["openai", "@modelcontextprotocol/sdk", "ai", "@playwright/mcp", "fastmcp"];

    const record = {
      id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      email,
      plan,
      source,
      packages: watchedPackages,
      webhookUrl: webhookUrl || null,
      createdAt: new Date().toISOString()
    };

    const resendKey = process.env.RESEND_API_KEY;
    const audienceId = DEFAULT_AUDIENCE_ID;

    let resendSynced = false;
    if (resendKey) {
      resendSynced = await addToResendAudience({
        resendKey,
        audienceId,
        email,
        firstName: `${plan}:${source}`.slice(0, 60),
        lastName: watchedPackages.slice(0, 5).join(",").slice(0, 120)
      });
    }

    const tmpSaved = await writeTmpRecord(record);

    if (!resendSynced && !tmpSaved) {
      return NextResponse.json(
        { ok: false, error: "We could not save your signup. Please try again in a minute." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      subscription: record,
      resendSynced,
      message: successMessage(email)
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Subscription request failed" },
      { status: 500 }
    );
  }
}
